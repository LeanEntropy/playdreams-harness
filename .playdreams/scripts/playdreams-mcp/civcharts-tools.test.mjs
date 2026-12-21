// The civcharts group: always listed and read-only; a keyless call is a tool error, never a throw;
// a civcharts fault leaves the rest of the server answering. Stubbed fetch, no network.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resetAuthMemory } from "../lib/civcharts-http.mjs";
import { json, KEY, project, stub } from "../lib/civcharts-testkit.mjs";
import { civchartsTools } from "./civcharts-tools.mjs";
import { createRegistry } from "./tool-registry.mjs";

const toolOf = (opts) => civchartsTools({ osEnv: {}, ...opts })[0];

test("one read-only tool; building it touches no disk", () => {
  const root = project(null);
  const tools = civchartsTools({ root });
  assert.deepEqual(
    tools.map((t) => t.name),
    ["civcharts_get"],
  );
  assert.equal(tools[0].annotations.readOnlyHint, true);
  assert.equal(existsSync(join(root, ".playdreams", "var", "cache", "civcharts")), false);
});

test("the group lists with no key; a call returns civcharts unavailable: no key", async () => {
  resetAuthMemory();
  const root = project(null);
  const reg = createRegistry({ config: {}, tools: civchartsTools({ root, osEnv: {} }) });
  assert.ok(reg.list().some((t) => t.name === "civcharts_get"));
  const r = await reg.call("civcharts_get", { endpoint: "charts" }, {});
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /^civcharts unavailable: noKey: no key/);
});

test("input problems are tool errors and send nothing", async () => {
  resetAuthMemory();
  const s = stub(() => json({ data: {} }));
  const t = toolOf({ root: project(), fetchImpl: s.fetchImpl });
  for (const args of [{ endpoint: "game" }, { endpoint: "game", id: "nope" }, { endpoint: "x" }]) {
    const r = await t.handler(args);
    assert.equal(r.isError, true, JSON.stringify(args));
  }
  assert.equal(s.calls.length, 0);
});

test("a stubbed success returns the data; the key never appears in the result", async () => {
  resetAuthMemory();
  const s = stub(() => json({ data: [{ rank: 1, id: "ios:1" }], asOf: "2026-11-25" }));
  const t = toolOf({ root: project(), fetchImpl: s.fetchImpl });
  const r = await t.handler({ endpoint: "charts", store: "ios", limit: 5 });
  assert.deepEqual(r.data, [{ rank: 1, id: "ios:1" }]);
  assert.equal(new URL(s.calls[0].url).search, "?store=ios&limit=5");
  assert.equal(JSON.stringify(r).includes(KEY), false);
});

test("an unexpected fault is a tool error; other groups keep answering", async () => {
  resetAuthMemory();
  const t = civchartsTools({
    get: async () => {
      throw new Error(`boom ${KEY}`);
    },
  });
  const pd = {
    name: "pd_status",
    description: "x",
    inputSchema: { type: "object" },
    handler: () => ({ ok: true }),
  };
  const reg = createRegistry({ config: {}, tools: [...t, pd] });
  const r = await reg.call("civcharts_get", { endpoint: "status" }, {});
  assert.equal(r.isError, true);
  assert.equal(r.content[0].text.includes(KEY.slice(3)), false);
  const ok = await reg.call("pd_status", {}, {});
  assert.notEqual(ok.isError, true);
});

test("an uncreatable cache dir: an unverified key is not sent, and the call is a tool error", async () => {
  resetAuthMemory();
  // A FILE where the cache dir should be: mkdir fails on every platform.
  const blocked = project();
  mkdirSync(join(blocked, ".playdreams", "var"), { recursive: true });
  writeFileSync(join(blocked, ".playdreams", "var", "cache"), "not a dir");
  const b = stub(() => json({ data: [2] }));
  const r = await toolOf({ root: blocked, fetchImpl: b.fetchImpl }).handler({ endpoint: "charts" });
  assert.equal(r.isError, true, "an unverified key is not sent when auth state cannot be stored");
  assert.match(r.content[0].text, /authState/);
  assert.equal(b.calls.length, 0);
});
