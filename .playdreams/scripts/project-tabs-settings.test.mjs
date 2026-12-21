// The Characters settings save (Sol review 2026-12-20 S3): the Local Blender jobs toggle runs
// Blender on this machine for agent tools, so its write is owner-only. The session token that
// linked MCP clients also hold is not enough: the route needs the page key, as the Sprites export
// and the publish button do.
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { readCharacterSettings } from "./characters-settings.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { projectRoutes } from "./project-tabs.mjs";

const PORT = 47123;
const TOKEN = "t".repeat(64);
const PAGE_KEY = "k".repeat(64);

function post(body, headers = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = "POST";
  req.headers = {
    "x-sprite-studio-token": TOKEN,
    host: `127.0.0.1:${PORT}`,
    origin: `http://127.0.0.1:${PORT}`,
    "content-type": "application/json",
    "x-pd-generation": "g1",
    ...headers,
  };
  return req;
}

function studio() {
  const repoRoot = makeTempDir("tabs-settings-");
  return {
    repoRoot,
    port: PORT,
    token: TOKEN,
    pageKey: () => PAGE_KEY,
    projectGeneration: "g1",
    projectLive: () => true,
  };
}

const save = (cfg, req) =>
  projectRoutes.get("POST plugin/characters/settings")(req, cfg, new URLSearchParams());

test("the settings save without the page key is refused 403 and writes nothing", async () => {
  const cfg = studio();
  const out = await save(cfg, post({ jobs: true }));
  assert.equal(out?.ok, false, JSON.stringify(out));
  assert.equal(out.status, 403);
  assert.equal(out.code, "BAD_PAGE_KEY");
  assert.equal(readCharacterSettings(cfg.repoRoot).jobs, false);
  const wrong = await save(cfg, post({ jobs: true }, { "x-pd-page-key": "x".repeat(64) }));
  assert.equal(wrong?.status, 403);
  assert.equal(readCharacterSettings(cfg.repoRoot).jobs, false);
});

test("the settings save with the page key is accepted", async () => {
  const cfg = studio();
  const out = await save(cfg, post({ jobs: true }, { "x-pd-page-key": PAGE_KEY }));
  assert.equal(out?.ok, true, JSON.stringify(out));
  assert.equal(out.jobs, true);
  assert.equal(readCharacterSettings(cfg.repoRoot).jobs, true);
});

test("the page sends the page key on every settings save", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(
    new URL("../studio-plugins/characters/client/main.js", import.meta.url),
    "utf8",
  );
  const saves = page.match(/apiFetch\("plugin\/characters\/settings",\{method:"POST"[^)]*\)/g);
  assert.equal(saves?.length, 2, "the jobs toggle and the colour priors");
  for (const call of saves) assert.match(call, /keyed:true/, call);
});
