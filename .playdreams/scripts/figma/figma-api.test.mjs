import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchBytes, fetchFrame, fetchRenders, parseFigmaTarget } from "./figma-api.mjs";
import { FRAME_ID, fakeFigma } from "./figma-testkit.mjs";

test("links: file, prototype, branch, instance node ids and a bare key", () => {
  const at = (s) => parseFigmaTarget(`https://www.figma.com/${s}`);
  assert.deepEqual(at("design/AbC123/My-File?node-id=12-34&t=x"), {
    fileKey: "AbC123",
    nodeId: "12:34",
  });
  assert.deepEqual(at("file/KEY9/Name"), { fileKey: "KEY9", nodeId: null });
  const proto = at("proto/KEY9/Name?page-id=0%3A1&node-id=1-2&starting-point-node-id=7%3A8");
  assert.deepEqual(proto, { fileKey: "KEY9", nodeId: "1:2" });
  assert.equal(at("design/MAIN/branch/BR1/Name?node-id=1-2").fileKey, "BR1");
  assert.equal(at("design/K/N?node-id=I5-6%3B7-8").nodeId, "I5:6;7:8");
  assert.deepEqual(parseFigmaTarget("AbC123"), { fileKey: "AbC123", nodeId: null });
});

test("anything that is not a Figma file is refused, not used as a key", () => {
  assert.throws(() => parseFigmaTarget("https://example.com/design/x"), /not a Figma/);
  assert.throws(() => parseFigmaTarget("https://www.figma.com/community/file/1"), /not a Figma/);
});

test("the frame request asks for transforms, and the token never reaches the CDN", async () => {
  const { fetch, calls } = fakeFigma();
  await fetchFrame({ fileKey: "K", nodeId: FRAME_ID, pat: "secret-token" }, { fetch });
  assert.match(calls[0].url, /geometry=paths/);
  assert.equal(calls[0].headers["X-Figma-Token"], "secret-token");
  await fetchBytes("https://cdn.test/fill/a", { fetch });
  assert.deepEqual(calls[1].headers, {});
});

test("renders are requested in batches", async () => {
  const { fetch, calls } = fakeFigma();
  const ids = Array.from({ length: 120 }, (_, i) => `1:${i}`);
  const urls = await fetchRenders({ fileKey: "K", pat: "p", ids }, { fetch });
  assert.equal(calls.length, 3);
  assert.equal(Object.keys(urls).length, 120);
});

test("API errors explain themselves and never carry the token", async () => {
  const reply =
    (status, headers = {}) =>
    async () => ({ ok: false, status, headers: new Headers(headers) });
  const ask = (fetch) =>
    fetchFrame({ fileKey: "K", nodeId: "1:2", pat: "secret-token" }, { fetch });
  await assert.rejects(ask(reply(429, { "retry-after": "30" })), /rate limited, retry after 30s/);
  await assert.rejects(
    ask(reply(403)),
    (e) => /cannot read/.test(e.message) && !/secret/.test(e.message),
  );
  const missing = async () => ({ ok: true, json: async () => ({ nodes: { "1:2": null } }) });
  await assert.rejects(ask(missing), /not found/);
});
