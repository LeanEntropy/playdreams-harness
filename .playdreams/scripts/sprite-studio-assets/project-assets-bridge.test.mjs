// The project-assets sandbox: the module runs in an opaque-origin frame that never holds the
// token, and the bridge answers only its frame, only allowlisted read-only GETs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  allowedApiPath,
  allowedMediaUrl,
  apiReply,
  createBridge,
  FRAME_SANDBOX,
  frameDoc,
  PD,
  REFUSED,
  responseFrom,
} from "./project-assets-bridge.js";

const TOKEN = "ab".repeat(32);
const GALLERY = JSON.stringify({ ok: true, items: [] });
const REPLY = { status: 200, statusText: "OK", contentType: "application/json", body: GALLERY };

function harness() {
  const sent = [];
  const calls = [];
  const win = { postMessage: (m, origin) => sent.push({ m, origin }) };
  const onMessage = createBridge({
    frame: { contentWindow: win },
    source: "export function mount() {}",
    apiFetch: async (...args) => {
      calls.push(["api", ...args]);
      return { status: 200, statusText: "OK", contentType: "application/json", body: GALLERY };
    },
    fetchMedia: async (...args) => {
      calls.push(["media", ...args]);
      return "BLOB";
    },
    onResize: (h) => calls.push(["resize", h]),
  });
  return { sent, calls, win, send: (data, source = win) => onMessage({ source, data }) };
}

test("the frame is sandboxed without same-origin and its document carries no token", () => {
  assert.equal(FRAME_SANDBOX, "allow-scripts");
  const doc = frameDoc();
  for (const leak of [
    "ssToken",
    "sessionStorage",
    "localStorage",
    "Sprite-Studio-Token",
    "SS_PAGE",
    TOKEN,
  ])
    assert.ok(!doc.includes(leak), leak);
  const loader = readFileSync(new URL("./project-assets.js", import.meta.url), "utf8");
  assert.match(loader, /setAttribute\("sandbox", FRAME_SANDBOX\)/);
  assert.ok(!/allow-same-origin/.test(loader + doc));
});

test("the allowlist: read-only Gallery and Images routes and their media, nothing else", () => {
  const P = `p-${"0".repeat(24)}`;
  const H = "d".repeat(64);
  for (const ok of [
    "gallery",
    "gallery?offset=0&limit=60",
    "gallery/facets",
    "gallery/item/a-1",
    "gallery/targets",
    `gallery/asset/${P}`,
    "gallery?versions=1&inProgress=1",
    "images",
    "images?subject=hero",
    "images/i-001",
    "images/i-001/lineage",
  ])
    assert.ok(allowedApiPath(ok), ok);
  for (const no of [
    "approve",
    "budget/requests",
    "settings",
    "settings/limits",
    "chat/send",
    "images/generate",
    "images/estimate",
    "images/backends",
    "gallery/rescan",
    "takes",
    "project-assets/module.js",
    "gallery/../settings",
    "images/i-001/../../settings",
    "gallery/item/a-1/x",
    "gallery/import",
    "gallery/asset/p-1",
    `gallery/asset/${P}/x`,
    `gallery/version/${P}/${H}`,
    "/api/art-studio/gallery",
    "gallery#x",
    "",
    null,
    7,
  ])
    assert.ok(!allowedApiPath(no), String(no));
  for (const ok of [
    "/api/art-studio/gallery/file/a-1",
    `/api/art-studio/gallery/ref/${"c".repeat(64)}`,
    "/media/art-studio/image/i-001.png",
    `/api/art-studio/gallery/version/${P}/${H}`,
    `/api/art-studio/gallery/preview/${P}/${H}?s=256&r=${H}`,
  ])
    assert.ok(allowedMediaUrl(ok), ok);
  for (const no of [
    "/api/art-studio/settings",
    "/media/art-studio/image/../../x.png",
    "https://evil/x.png",
    "/media/art-studio/hero/reference/1.png",
    `/api/art-studio/gallery/version/${P}/${H}/x`,
    `/api/art-studio/gallery/version/../${H}`,
    `/api/art-studio/gallery/preview/${P}/${H}`,
    `/api/art-studio/gallery/preview/${P}/${H}?s=256&r=${H}&x=1`,
    "/api/art-studio/gallery/import",
  ])
    assert.ok(!allowedMediaUrl(no), no);
});

test("a non-allowlisted route is refused through the bridge and never fetched", async () => {
  const h = harness();
  for (const arg of ["approve", "settings", "budget/requests", "chat/send", "images/generate"]) {
    await h.send({ pd: PD, id: 1, op: "api", arg });
    assert.deepEqual(h.sent.at(-1).m, { pd: PD, id: 1, ok: false, error: REFUSED });
  }
  await h.send({ pd: PD, id: 2, op: "post", arg: "gallery" });
  assert.equal(h.sent.at(-1).m.error, REFUSED);
  assert.deepEqual(h.calls, []);
});

test("an allowlisted GET is proxied with the path alone: no method, header or body from the frame", async () => {
  const h = harness();
  await h.send({
    pd: PD,
    id: 3,
    op: "api",
    arg: "gallery",
    method: "POST",
    headers: { "X-Sprite-Studio-Token": TOKEN },
    body: "x",
  });
  assert.deepEqual(h.calls, [["api", "gallery"]]);
  assert.deepEqual(h.sent.at(-1).m, { pd: PD, id: 3, ok: true, data: REPLY });
  await h.send({ pd: PD, id: 4, op: "media", arg: "/media/art-studio/image/i-002.png" });
  assert.deepEqual(h.calls.at(-1), ["media", "/media/art-studio/image/i-002.png"]);
  assert.equal(h.sent.at(-1).m.data, "BLOB");
  assert.ok(!JSON.stringify(h.sent).includes(TOKEN));
});

test("messages from any other source are ignored; the source is sent once, on ready", async () => {
  const h = harness();
  const other = { postMessage: () => assert.fail("never answered") };
  assert.equal(await h.send({ pd: PD, op: "ready" }, other), false);
  assert.equal(await h.send({ pd: PD, id: 5, op: "api", arg: "gallery" }, other), false);
  assert.equal(await h.send({ pd: PD, id: 5, op: "api", arg: "gallery" }, null), false);
  assert.equal(await h.send({ id: 5, op: "api", arg: "gallery" }), false, "not a bridge message");
  assert.deepEqual(h.calls, []);
  assert.equal(h.sent.length, 0);
  await h.send({ pd: PD, op: "ready" });
  await h.send({ pd: PD, op: "ready" });
  assert.equal(h.sent.filter((s) => s.m.op === "init").length, 1);
  await h.send({ pd: PD, op: "resize", arg: 99999 });
  assert.deepEqual(h.calls.at(-1), ["resize", 4000]);
});

test("in the frame apiFetch resolves to a real Response the module can read", async () => {
  const h = harness();
  await h.send({ pd: PD, id: 6, op: "api", arg: "gallery", method: "POST", body: "x" });
  const r = responseFrom(h.sent.at(-1).m.data);
  assert.ok(r instanceof Response);
  assert.equal(r.ok, true);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "application/json");
  assert.deepEqual(await r.clone().json(), { ok: true, items: [] });
  assert.equal(await r.clone().text(), GALLERY);
  assert.equal((await r.blob()).size, GALLERY.length);
  // An HTTP error is a Response too (r.ok false), not a rejection; a null-body status stays legal.
  const nf = responseFrom(apiReply({ status: 404, body: '{"ok":false}' }));
  assert.equal(nf.ok, false);
  assert.equal(nf.status, 404);
  assert.equal(responseFrom(apiReply({ status: 204, body: "" })).status, 204);
  // Junk from the parent side is normalised, never thrown inside the frame.
  assert.deepEqual(apiReply({ status: 42, body: 7 }), {
    status: 502,
    statusText: "",
    contentType: "application/json",
    body: "",
  });
  // The frame wires the same constructor into studio.apiFetch.
  const doc = frameDoc();
  assert.ok(doc.includes("new Response("));
  assert.match(doc, /apiFetch: \(path\) => call\("api", path\)\.then\(responseFrom\)/);
});
