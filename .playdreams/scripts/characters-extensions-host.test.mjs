// Studio extensions on the studio host (plan 2026-12-23, Tasks 2, 3 and 5), through the real plugin
// dispatcher: session check, edit target, and what the page gets back.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { bindExtensions } from "../studio-plugins/characters/server/extension-routes.mjs";
import {
  CLOAK,
  project,
  WET_COAT,
} from "../studio-plugins/characters/tests/extension-fixtures.mjs";
import { resolveWriteTarget } from "./art-write-root.mjs";
import { invoke } from "./playdreams-mcp/action-registry.mjs";
import { projectRoutes } from "./project-tabs.mjs";
import { serveProjectRoute } from "./project-tabs-http.mjs";

const PORT = 47124;
const TOKEN = "t".repeat(64);
const HEADERS = {
  "x-sprite-studio-token": TOKEN,
  host: `127.0.0.1:${PORT}`,
  origin: `http://127.0.0.1:${PORT}`,
};

function studio(root) {
  return {
    repoRoot: root,
    port: PORT,
    token: TOKEN,
    projectGeneration: "g1",
    projectLive: () => true,
  };
}

/** One request through serveProjectRoute, as the studio router sends it. */
async function call(root, leaf, { method = "GET", body, headers = HEADERS } = {}) {
  const url = new URL(`http://127.0.0.1:${PORT}/api/art-studio/plugin/characters/${leaf}`);
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  Object.assign(req, { method, headers, url: url.pathname + url.search });
  const out = { status: 0, headers: {}, body: "" };
  const res = {
    setHeader() {},
    writeHead(status, h) {
      Object.assign(out, { status, headers: h });
      return res;
    },
    end(b) {
      out.body = String(b ?? "");
    },
  };
  const rest = `plugin/characters/${url.pathname.split("/").at(-1)}`;
  const served = await serveProjectRoute(req, res, studio(root), {
    method,
    rest,
    rawPath: url.pathname,
    url,
  }).catch((e) => ({ refused: e.message }));
  if (served !== true) return { status: 0, refused: served?.refused ?? "no such route" };
  return { ...out, json: JSON.parse(out.body) };
}

test("GET extensions lists the project's extensions, for a session only", async () => {
  const p = project();
  assert.ok(projectRoutes.has("GET plugin/characters/extensions"));
  assert.deepEqual((await call(p.root, "extensions")).json, {
    ok: true,
    engine: "web",
    extensions: [],
    generation: "g1",
  });
  p.add(WET_COAT);
  p.put(".playdreams/studio-extensions/local-broken/extension.json", "{");
  const { json } = await call(p.root, "extensions");
  assert.deepEqual(
    json.extensions.map((e) => [e.id, e.layer, !!e.problem]),
    [
      ["local-broken", "game", true],
      ["local-wet-coat", "game", false],
    ],
  );
  const none = await call(p.root, "extensions", { headers: { host: HEADERS.host } });
  assert.notEqual(none.status, 200);
});

test("the list follows the project's engine", async () => {
  const p = project("unity");
  p.add(WET_COAT);
  p.add(CLOAK);
  const { json } = await call(p.root, "extensions");
  assert.deepEqual(
    json.extensions.map((e) => e.id),
    ["local-cloak-weather"],
  );
});

const VALUES = "extension-values?id=fox&extension=local-wet-coat";

test("the page's save is fenced: session, origin, generation and the tab's edit target", async () => {
  const p = project();
  execFileSync("git", ["init", "-q", p.root], { windowsHide: true });
  p.fox();
  p.add(WET_COAT);
  const headers = {
    ...HEADERS,
    "content-type": "application/json",
    "x-pd-generation": "g1",
    "x-pd-edit-target": resolveWriteTarget(p.root, { workdir: p.root }).checkoutId,
  };
  const save = (over = {}) =>
    call(p.root, VALUES, {
      method: "POST",
      body: { previous: null, values: { wetness: 0.4 } },
      headers: { ...headers, ...over },
    });
  const read = async () => (await call(p.root, "extension-values?id=fox")).json.extensions[0];
  for (const over of [
    { "x-sprite-studio-token": "" },
    { origin: "https://invalid.example" },
    { "x-pd-generation": "old" },
    { "x-pd-edit-target": undefined },
    { "x-pd-edit-target": "w-000000000000" },
  ]) {
    assert.notEqual((await save(over)).status, 200, JSON.stringify(over));
    assert.equal((await read()).saved, null, JSON.stringify(over));
  }
  const ok = await save();
  assert.equal(ok.status, 200, JSON.stringify(ok));
  assert.equal(ok.json.generation, "g1");
  const stale = await save();
  assert.deepEqual([stale.status, stale.json.code], [409, "STALE"]);
  assert.deepEqual((await read()).values, { wetness: 0.4, fur: 0 });
});

test("char_extensions reads and char_draft saves through the real registry, in the linked checkout only", async () => {
  const p = project();
  p.fox();
  p.add(WET_COAT);
  const meta = { via: "mcp", linkId: "lnk_test" };
  const run = (name, args, over = {}) =>
    invoke(name, args, { ...meta, ...over }, { deps: { studio: studio(p.root) } });
  const draft = (previous, values) => ({
    id: "fox",
    kind: "extension",
    workdir: p.root,
    payload: { extension: "local-wet-coat", previous, values },
  });
  const [before] = (await run("char_extensions", { id: "fox" })).extensions;
  assert.equal(before.previous, null);
  const saved = await run("char_draft", draft("", { wetness: 0.4 }));
  const [after] = (await run("char_extensions", { id: "fox" })).extensions;
  assert.deepEqual([after.previous, after.values], [saved.previous, { wetness: 0.4, fur: 0 }]);
  await assert.rejects(run("char_draft", draft("", { wetness: 1 })), /changed since/);
  await assert.rejects(run("char_draft", draft(saved.previous, { wetness: 9 })), /"wetness"/);
  const elsewhere = project();
  await assert.rejects(
    run("char_draft", { ...draft(saved.previous, { wetness: 1 }), workdir: elsewhere.root }),
  );
  await assert.rejects(
    run("char_draft", draft(saved.previous, { wetness: 1 }), { linkId: undefined }),
  );
  const page = (await call(p.root, "extension-values?id=fox")).json.extensions[0];
  assert.deepEqual(page, after);
});

test("GET extension-module sends one listed extension's checked effect file, as JSON", async () => {
  const p = project();
  p.add(WET_COAT);
  const read = (id, over) => call(p.root, `extension-module?id=${id}`, over);
  const ok = await read("local-wet-coat");
  assert.equal(ok.status, 200);
  assert.match(ok.headers["Content-Type"] ?? ok.headers["content-type"], /application\/json/);
  assert.deepEqual(Object.keys(ok.json).sort(), ["id", "ok", "sha256", "source", "three"]);
  assert.equal(ok.json.three, null);
  p.put("prototypes/fox-run/node_modules/three/package.json", { version: "0.185.1" });
  assert.equal((await read("local-wet-coat")).json.three, "0.185.1");
  const source = readFileSync(join(p.root, WET_COAT.preview.stage));
  assert.equal(ok.json.source, source.toString("utf8"));
  assert.equal(ok.json.sha256, createHash("sha256").update(source).digest("hex"));
  const secret = "export function mount() { return 'not listed'; }";
  p.put("src/other.js", secret);
  p.add({ ...WET_COAT, id: "local-bad", preview: { stage: "../outside.js" } });
  p.add({ ...WET_COAT, id: "local-bare", preview: undefined });
  for (const id of [
    "local-bad",
    "local-bare",
    "local-gone",
    "src/other.js",
    "..",
    "",
    "local-wet-coat&x=1",
  ]) {
    const r = await read(id);
    assert.notEqual(r.status, 200, id);
    assert.doesNotMatch(r.body ?? "", /not listed|mount/, id);
  }
  for (const headers of [
    { host: HEADERS.host },
    { ...HEADERS, "x-sprite-studio-token": "f".repeat(64) },
    { ...HEADERS, host: "evil.example" },
  ])
    assert.notEqual((await read("local-wet-coat", { headers })).status, 200);
  assert.notEqual((await read("local-wet-coat", { method: "POST", body: {} })).status, 200);
});

test("a failed import names the changed files in its message, the only part the host sends", async () => {
  const routes = {};
  bindExtensions(
    {
      extensions: {
        preview: {
          importNow: async () => ({
            ok: false,
            code: "IMPORT",
            error: "Godot could not import the game.",
            changed: ["a", "b", "c", "d", "e", "f"],
            total: 9,
          }),
        },
      },
      generation: "g1",
      canWrite: () => true,
      readJson: async () => ({}),
      routes: { get() {}, post: (name, run) => (routes[name] = run) },
    },
    () => {},
  );
  const reply = await routes["extension-import"](
    { method: "POST", headers: { "x-pd-generation": "g1" } },
    new URLSearchParams(),
  );
  assert.deepEqual(reply, {
    ok: false,
    status: 409,
    code: "IMPORT",
    error: "Godot could not import the game. Changed: a, b, c, d, e and 4 more.",
  });
});
