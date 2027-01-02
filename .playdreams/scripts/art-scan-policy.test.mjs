// The one exclusion policy (spec 2026-11-21 §3-5): mandatory exclusions, the editable Ignored
// folders with their defaults, policy versioning in the scan, and the settings write paths (the
// tool, the Settings route, the Gallery's Ignore this folder). No restart anywhere: every reader
// re-reads the policy.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { queryGallery } from "./art-gallery-query.mjs";
import { describeIgnoredFolders, setIgnoredFolders } from "./art-ignored-folders.mjs";
import { classifyLocation, locationContext } from "./art-registry-media.mjs";
import { scanArt } from "./art-registry-scan.mjs";
import { DEFAULT_IGNORED, exclusionPolicy, normalizeFolder } from "./art-scan-policy.mjs";
import { call, makeRepo, png } from "./lib/art-gallery-testkit.mjs";
import { PAGE_KEY } from "./lib/sprite-studio-api-testkit.mjs";
import { STUDIO_SETTINGS_ACTIONS } from "./playdreams-mcp/actions-studio-settings.mjs";

const settle = (root) => {
  let r;
  for (let i = 0; i < 100; i++) {
    r = scanArt(root, {});
    if (r.complete || r.error) return r;
  }
  return r;
};
const listed = async (ctx) =>
  (await call(ctx, "GET", "gallery?limit=200")).json.items.map((x) => x.path).sort();
const settingsSet = STUDIO_SETTINGS_ACTIONS.find((a) => a.name === "studio_settings_set");

test("normalizeFolder: project-relative folders only; .git and the studio tree are not entries", () => {
  assert.equal(normalizeFolder(" ./Game/exports/ "), "Game/exports");
  assert.equal(normalizeFolder("a\\b"), "a/b");
  for (const bad of ["", ".", "/abs", "C:/x", "../up", "a/../b", ".git", 7, "a//"])
    assert.equal(normalizeFolder(bad), bad === "a//" ? "a" : null, String(bad));
});

test("defaults keep today's exclusions; a bare name matches at any depth, a path only itself", () => {
  const p = exclusionPolicy(null);
  for (const d of DEFAULT_IGNORED) assert.ok(p.names.has(d), d);
  const ctx = { gameDir: ".", ignore: p };
  for (const rel of ["node_modules/x.png", "Game/addons/node_modules/x.png", "a/.git/x.png"])
    assert.equal(classifyLocation(rel, ctx), "excluded", rel);
  assert.equal(classifyLocation(".worktrees/w/a.png", ctx), "excluded", "mandatory root");
  const own = exclusionPolicy({ artStudio: { ignoredFolders: ["Game/exports"] } });
  const c2 = { gameDir: ".", ignore: own };
  assert.equal(classifyLocation("Game/exports/a.png", c2), "excluded");
  assert.notEqual(classifyLocation("Other/exports/a.png", c2), "excluded");
  assert.notEqual(
    classifyLocation("dist/a.png", c2),
    "excluded",
    "a custom list replaces defaults",
  );
  assert.equal(classifyLocation("x/.git/a.png", c2), "excluded", ".git stays mandatory");
  assert.notEqual(own.hash, p.hash);
});

test("removing a default ignore shows dist/art.png; adding one hides it — no restart", async () => {
  const { repoRoot, ctx } = makeRepo("art-policy-", {
    "dist/art.png": png(3),
    "art/keep.png": png(4),
  });
  settle(repoRoot);
  assert.deepEqual(await listed(ctx), ["art/keep.png"]);
  setIgnoredFolders(repoRoot, { remove: ["dist"] });
  const r = settle(repoRoot);
  assert.equal(r.complete, true);
  assert.deepEqual(await listed(ctx), ["art/keep.png", "dist/art.png"], "found by the next scan");
  setIgnoredFolders(repoRoot, { add: ["dist"] });
  assert.deepEqual(await listed(ctx), ["art/keep.png"], "hidden at once, before any scan");
  settle(repoRoot);
  assert.equal(locationContext(repoRoot).ignore.names.has("dist"), true);
});

test("a policy change re-lists every folder once; an unchanged policy reads none", () => {
  const { repoRoot } = makeRepo("art-policy-relist-", { "a/b/c.png": png(5) });
  settle(repoRoot);
  const cache = () =>
    JSON.parse(
      readFileSync(join(repoRoot, ".playdreams/var/art/registry/scan-cache.json"), "utf8"),
    );
  const before = cache().policy;
  assert.match(before, /^[0-9a-f]{16}:[0-9a-f]{12}$/); // exclusion hash : media-kind policy
  setIgnoredFolders(repoRoot, { add: ["zzz"] });
  const r = scanArt(repoRoot, {});
  assert.notEqual(cache().policy, before, "the new policy is recorded");
  assert.equal(r.added.length, 0, "nothing re-registered: only listings were invalidated");
});

test("legacy artStudio.excludeDirs is honoured, then folded into the list on the first write", () => {
  const { repoRoot } = makeRepo("art-policy-legacy-");
  const cfgPath = join(repoRoot, ".playdreams/config.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  writeFileSync(cfgPath, JSON.stringify({ ...cfg, artStudio: { excludeDirs: ["dev/.attic"] } }));
  assert.ok(describeIgnoredFolders(repoRoot).folders.includes("dev/.attic"));
  setIgnoredFolders(repoRoot, { add: ["Game/exports"] });
  const after = JSON.parse(readFileSync(cfgPath, "utf8")).artStudio;
  assert.equal(after.excludeDirs, undefined);
  assert.ok(after.ignoredFolders.includes("dev/.attic"));
  assert.ok(after.ignoredFolders.includes("node_modules"), "the defaults it started from stay");
  assert.equal(JSON.parse(readFileSync(cfgPath, "utf8")).gameDir, "Game", "other keys kept");
});

test("studio_settings_set changes Ignored folders as the page does; get shows them", () => {
  const { repoRoot } = makeRepo("art-policy-tool-");
  const deps = { studio: { repoRoot } };
  const ch = (c) =>
    settingsSet.handler({ changes: [{ key: "artStudio.ignoredFolders", ...c }] }, deps, {});
  const out = ch({ add: ["Game/exports"], remove: ["dist"] });
  assert.equal(out.ok, true);
  const f = out.settings.ignoredFolders;
  assert.ok(f.folders.includes("Game/exports"));
  assert.ok(!f.folders.includes("dist"));
  assert.deepEqual(f.defaults, DEFAULT_IGNORED);
  assert.throws(() => ch({ add: ["../x"] }), { code: "BAD_FOLDER" });
  assert.throws(() => ch({ value: "x" }), { code: "BAD_ARGS" });
  assert.deepEqual(ch({ reset: true }).settings.ignoredFolders.folders, DEFAULT_IGNORED);
});

test("Gallery Ignore this folder: page key required; the item then leaves the list", async () => {
  const { repoRoot, ctx } = makeRepo("art-policy-gallery-", {
    "art/old/a.png": png(6),
    "art/b.png": png(7),
  });
  settle(repoRoot);
  const body = { folder: "art/old" };
  const wrong = { "content-type": "application/json", "x-pd-page-key": "x".repeat(64) };
  const keyless = await call(ctx, "POST", "gallery/ignore-folder", wrong, body);
  assert.equal(keyless.status, 403);
  assert.equal(keyless.json.code, "BAD_PAGE_KEY");
  const headers = { "content-type": "application/json", "x-pd-page-key": PAGE_KEY };
  const ok = await call(ctx, "POST", "gallery/ignore-folder", headers, body);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.added, ["art/old"]);
  assert.deepEqual(await listed(ctx), ["art/b.png"]);
  const bad = await call(ctx, "POST", "gallery/ignore-folder", headers, { folder: "/etc" });
  assert.equal(bad.status, 400);
});

test("the Settings section escapes folder names and is read-only without the page key", async () => {
  const { renderFoldersSection } = await import("./sprite-studio-assets/settings-folders.js");
  const v = { ...describeIgnoredFolders(makeRepo("art-policy-ui-").repoRoot), folders: ["<b>x"] };
  const html = renderFoldersSection(v, true);
  assert.ok(html.includes("&lt;b&gt;x") && !html.includes("<b>x"));
  assert.ok(html.includes('data-unignore="&lt;b&gt;x"'));
  assert.ok(!renderFoldersSection(v, false).includes("data-unignore"));
  assert.equal(normalizeFolder(".playdreams/var/jen"), null);
});

const SCREENCAST =
  "prototypes/cozyraft/test-results/.playwright-artifacts-0/traces/screencast/page@5a1b-1700.jpeg";

test("test and Playwright output is never art, even under a custom Ignored folders list", () => {
  const own = exclusionPolicy({ artStudio: { ignoredFolders: ["Game/exports"] } });
  for (const ignore of [exclusionPolicy(null), own])
    for (const rel of [
      SCREENCAST,
      "test-results/run/shot.png",
      "web/.playwright-artifacts-3/a.png",
      "playwright-report/data/a.png",
      "blob-report/a.png",
      "prototypes/p/.vite/deps/a.png",
    ])
      assert.equal(classifyLocation(rel, { gameDir: ".", ignore }), "excluded", rel);
  assert.ok(exclusionPolicy(null).names.has("coverage"), "coverage is an editable default");
  assert.equal(normalizeFolder("test-results"), null, "already mandatory");
  assert.equal(normalizeFolder(".playwright-artifacts-0"), null, "already mandatory");
  assert.ok(
    describeIgnoredFolders(makeRepo("art-policy-pw-").repoRoot).mandatory.includes(".playwright*"),
  );
});

test("the scan skips test-results; pre-existing rows there (missing on disk too) leave the Gallery", async () => {
  const { repoRoot, ctx } = makeRepo("art-policy-tests-", {
    [SCREENCAST]: png(8),
    "prototypes/cozyraft/test-results/shot.png": png(9),
    "art/keep.png": png(10),
  });
  settle(repoRoot);
  assert.deepEqual(await listed(ctx), ["art/keep.png"]);
  const rec = (artId, path) => ({ artId, createdAt: "2026-12-01T00:00:00.000Z", file: { path } });
  const old = [rec("pw", SCREENCAST), rec("tr", "test-results/gone.png"), rec("ok", "art/a.png")];
  const lctx = {
    ...locationContext(repoRoot),
    missing: new Set([SCREENCAST, "test-results/gone.png"]),
  };
  assert.deepEqual(
    queryGallery(old, lctx, {}).items.map((i) => i.artId),
    ["ok"],
    "indexed before the rule: hidden at read time, missing or not",
  );
});
