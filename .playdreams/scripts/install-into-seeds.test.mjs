// @policy-exempt: installer unit tests, slow; the full suite runs them
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  copyDecision,
  DECLINED_PATH,
  hashContent,
  inManagedHashScope,
  install,
  readDeclined,
  SEED_HASHES_PATH,
  SEED_IF_ABSENT,
  SEED_NEVER_REFRESH,
} from "./install-into.mjs";
import { NEWG, RECON, REPO_ROOT, SHOT, seedSplitFs, shotFs } from "./install-into-testkit.mjs";
import { SETTINGS_REL } from "./settings-hooks-merge.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
// --- seed split: current vs customized, sidecars (fixture: seedSplitFs in the testkit) ---

test("install splits skipped seeds into current vs customized + writes sidecars", () => {
  const fsLike = seedSplitFs();
  const report = install({
    fsLike,
    sourceRoot: ".",
    targetRoot: "target",
    writeSeedSidecars: true,
  });
  assert.deepEqual(report.customized, [NEWG]);
  assert.deepEqual(report.current, [RECON]);
  assert.ok(report.skipped.includes(".mcp.json"), "state seed preserved in skipped");
  assert.equal(fsLike._f[`target/${NEWG}.harness-new`], "v2-new", "sidecar written with new stock");
  assert.equal(fsLike._f[`target/${NEWG}`], "hand-edited", "user file untouched");
});

test("CLAUDE.md is project-owned: preserved on update with NO .harness-new sidecar", () => {
  const fsLike = seedSplitFs();
  const report = install({
    fsLike,
    sourceRoot: ".",
    targetRoot: "target",
    writeSeedSidecars: true,
  });
  assert.ok(
    report.skipped.includes("CLAUDE.md"),
    "CLAUDE.md preserved (skipped), not classified customized",
  );
  assert.ok(
    !report.customized.includes("CLAUDE.md"),
    "CLAUDE.md is never in the customized/sidecar bucket",
  );
  assert.ok(
    !("target/CLAUDE.md.harness-new" in fsLike._f),
    "no CLAUDE.md.harness-new sidecar — the harness must not offer its version",
  );
  assert.equal(fsLike._f["target/CLAUDE.md"], "my custom claude", "project's CLAUDE.md untouched");
});

test("install with writeSeedSidecars:false writes no sidecars (explicit opt-out)", () => {
  const fsLike = seedSplitFs();
  const report = install({
    fsLike,
    sourceRoot: ".",
    targetRoot: "target",
    writeSeedSidecars: false,
  });
  assert.deepEqual(report.customized, [NEWG]);
  assert.deepEqual(report.current, [RECON]);
  assert.ok(!(`target/${NEWG}.harness-new` in fsLike._f), "no sidecar when opted out");
});

test("install writes sidecars by DEFAULT (no option passed)", () => {
  // The sidecar is the ONLY protection a customized file gets. It used to be opt-in, so the
  // install-into CLI (and /install-to-existing-game with it) wrote none at all.
  const fsLike = seedSplitFs();
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.deepEqual(report.customized, [NEWG]);
  assert.equal(fsLike._f[`target/${NEWG}.harness-new`], "v2-new", "sidecar written by default");
  assert.equal(fsLike._f[`target/${NEWG}`], "hand-edited", "user file untouched");
});

test("CLAUDE.md is never sidecar'd, even with sidecars on by default", () => {
  const fsLike = seedSplitFs();
  install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.ok(
    !("target/CLAUDE.md.harness-new" in fsLike._f),
    "project-owned CLAUDE.md must not gain a sidecar from the default flip",
  );
  assert.equal(fsLike._f["target/CLAUDE.md"], "my custom claude");
});

// --- declined: deleting a seed sticks (3b) ---

test("copyDecision: a declined path never copies, in any target state; force overrides", () => {
  for (const targetExists of [true, false]) {
    assert.equal(copyDecision(SHOT, { targetExists, declined: true }), "decline");
  }
  assert.equal(copyDecision(SHOT, { targetExists: false, declined: true, force: true }), "copy");
  // and without a decline it still resurrects — the bug this closes
  assert.equal(copyDecision(SHOT, { targetExists: false }), "copy");
});

test("readDeclined: absent → empty, malformed → empty (never throws), valid → the path set", () => {
  const fsOf = (content) => ({
    readFileSync: (p) => {
      if (content == null || !p.replaceAll("\\", "/").endsWith(DECLINED_PATH))
        throw new Error("ENOENT");
      return content;
    },
  });
  assert.equal(readDeclined(fsOf(null), "t").size, 0, "absent file");
  assert.equal(readDeclined(fsOf("{not json"), "t").size, 0, "malformed JSON");
  assert.equal(readDeclined(fsOf('{"declined":"nope"}'), "t").size, 0, "wrong shape");
  const set = readDeclined(
    fsOf(JSON.stringify({ declined: [{ path: SHOT, reason: "own one" }] })),
    "t",
  );
  assert.ok(set.has(SHOT));
  // a bare string list is accepted too
  assert.ok(readDeclined(fsOf(JSON.stringify({ declined: [SHOT] })), "t").has(SHOT));
});

test("install honors a declined SEED but ignores a declined framework module", () => {
  const PATHS = ".playdreams/scripts/paths.mjs";
  const fsLike = shotFs({
    ".playdreams/template-manifest.json": JSON.stringify({
      managed: { files: [SHOT, PATHS], directories: [] },
    }),
    [PATHS]: "export const X = 1;\n",
    [`target/${DECLINED_PATH}`]: JSON.stringify({ declined: [{ path: SHOT }, { path: PATHS }] }),
  });
  // engine declared, so the seed reaches the DECLINE branch this test is about (a wrong-engine
  // seed is skipped earlier, and reported as wrongEngineSeeds instead).
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target", engine: "godot" });
  assert.deepEqual(report.declined, [SHOT], "the seed is honored");
  assert.ok(!(`target/${SHOT}` in fsLike._f), "declined seed stays absent");
  // Declining a framework module would brick the project with ERR_MODULE_NOT_FOUND.
  assert.deepEqual(report.declinedIgnored, [PATHS]);
  assert.ok(`target/${PATHS}` in fsLike._f, "framework module ships regardless");
});

test("shipped seed-hashes.json: valid, includes a current stock, excludes project-owned + state seeds", (t) => {
  // HARNESS-REPO-ONLY: harness-dev/ never ships → repo marker.
  if (!existsSync(join(REPO_ROOT, "harness-dev")))
    return t.skip("installed project — seed may be customized");
  const map = JSON.parse(readFileSync(join(REPO_ROOT, SEED_HASHES_PATH), "utf8"));
  // an auto-refresh-eligible seed (a command doc) lists its CURRENT shipped hash — guards a stale generator.
  const RECON = ".claude/commands/reconcile.md";
  assert.ok(Array.isArray(map[RECON]) && map[RECON].length > 0);
  const currentRecon = hashContent(readFileSync(join(REPO_ROOT, RECON), "utf8"));
  assert.ok(
    map[RECON].includes(currentRecon),
    "current reconcile.md hash present — regenerate seed-hashes.json",
  );
  // project-owned docs are NEVER auto-refreshed (no hash list → install never refreshes/sidecars them)
  assert.ok(!("CLAUDE.md" in map), "CLAUDE.md must not be auto-refreshable (project-owned)");
  assert.ok(!("AGENTS.md" in map), "AGENTS.md must not be auto-refreshable (project-owned)");
  // state seeds are NEVER auto-refreshable
  assert.ok(!(".mcp.json" in map), ".mcp.json must not be auto-refreshable");
  assert.ok(!(".playdreams/config.json" in map), "config.json must not be auto-refreshable");
});

test("copyDecision: framework copies, seed-if-absent preserves, .gitignore merges", () => {
  // framework: always copy
  assert.equal(copyDecision(".playdreams/scripts/mcp-build.mjs", { targetExists: true }), "copy");
  // seed present -> skip (don't clobber the project's own)
  assert.equal(copyDecision("CLAUDE.md", { targetExists: true }), "skip");
  assert.equal(copyDecision(".mcp.json", { targetExists: true }), "skip");
  assert.equal(
    copyDecision(".playdreams/config.json", { targetExists: true }),
    "skip",
    "project config preserved on re-run",
  );
  // seed absent -> copy
  assert.equal(copyDecision("CLAUDE.md", { targetExists: false }), "copy");
  // --force overrides seed protection
  assert.equal(copyDecision("CLAUDE.md", { targetExists: true, force: true }), "copy");
  // .gitignore is always special-merged
  assert.equal(copyDecision(".gitignore", { targetExists: true }), "gitignore");
  assert.equal(copyDecision(".gitignore", { targetExists: false }), "gitignore");
});

// The two STATE SEEDS (.mcp.json, .playdreams/config.json) are what keep an EXISTING project from
// acquiring harness-side configuration it never opted into. The guarantee is an ABSENCE: neither is
// a key in seed-hashes.json, so seedDisposition stays null and the stale-stock "refresh" branch is
// unreachable — copyDecision can only answer "skip". The shipped-seed-hashes test above asserts that
// absence; this one pins the other half, the ONE path that defeats it.
test("state seeds: preserved on every ordinary run, overwritten only by --adopt-all's force", () => {
  const STATE_SEEDS = [".mcp.json", ".playdreams/config.json"];
  for (const p of STATE_SEEDS) {
    // Every ordinary install AND update: preserved, whatever the disposition says. A state seed has
    // no hash list, so "stale-stock" can never be computed for it — asserted here anyway, because
    // the failure being guarded is someone ADDING it to seed-hashes.json, which would silently turn
    // this into "refresh" and overwrite the project's own file.
    assert.equal(copyDecision(p, { targetExists: true }), "skip", `${p} preserved on a normal run`);
    assert.equal(
      copyDecision(p, { targetExists: true, seedDisposition: "stale-stock" }),
      "refresh",
      `${p} would REFRESH if it ever gained a seed-hashes entry — which is why it must not have one`,
    );
    // The documented destructive path: runUpdate({adoptAll:true}) passes force:true into install()
    // (pinned in update-harness.test.mjs, "--adopt-all passes force into install()"). This is the
    // only way a project's own .mcp.json/config.json is overwritten wholesale. User-typed and
    // deliberate — pinned so it cannot drift into happening by accident.
    assert.equal(
      copyDecision(p, { targetExists: true, force: true }),
      "copy",
      `${p} IS overwritten by --adopt-all (force) — destructive, by request`,
    );
  }
});

test("model-router.mjs is a normal harness file: an edited copy is preserved, a stock one refreshed", () => {
  const ROUTER = ".playdreams/scripts/model-router.mjs";
  assert.ok(!SEED_IF_ABSENT.has(ROUTER), "its model choice lives in config.json `routing`");
  assert.ok(inManagedHashScope(ROUTER));
  const d = (o) => copyDecision(ROUTER, { targetExists: true, managedScope: true, ...o });
  assert.equal(d({ managedDisposition: "customized" }), "skip", "never clobbered");
  assert.equal(d({ managedDisposition: "unknown" }), "skip");
  assert.equal(d({ managedDisposition: "stale-stock" }), "copy");
  assert.equal(copyDecision(ROUTER, { targetExists: false, managedScope: true }), "copy");
});

test("SEED_IF_ABSENT covers the project-customizable files", () => {
  for (const p of [
    ".mcp.json",
    "CLAUDE.md",
    ".playdreams/config.json",
    ".claude/settings.json",
    ".claude/settings.local.json.example",
    ".claude/commands/select-engine.md",
  ]) {
    assert.ok(SEED_IF_ABSENT.has(p), `${p} should be seed-if-absent`);
  }
  // settings.json is seed-if-absent for the USER's keys only: its harness-owned hook wiring is
  // merged on every update (settings-hooks-merge.mjs), never left to a sidecar. Pin the path the
  // merge keys on to the seed set so the two contracts cannot drift apart.
  assert.ok(SEED_IF_ABSENT.has(SETTINGS_REL) && !SEED_NEVER_REFRESH.has(SETTINGS_REL));
  // project-owned docs are seed-if-absent AND never-refresh
  for (const p of ["CLAUDE.md", "AGENTS.md"]) {
    assert.ok(
      SEED_IF_ABSENT.has(p) && SEED_NEVER_REFRESH.has(p),
      `${p} should be seed-if-absent + never-refresh`,
    );
  }
});
