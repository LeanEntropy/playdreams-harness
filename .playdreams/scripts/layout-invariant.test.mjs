// Guards the directory-restructure invariants (Codex review #3): the installer/
// updater must never touch per-project state under .playdreams/var/, and must
// never delete a LEGACY state DIR root or a LIVE legacy state FILE on update
// (that would destroy a project's unmigrated scope-state / art / companion
// history before migrate-layout runs). Retired dead files (e.g. .jen/config.json)
// stay removable — they are not live state.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as P from "./paths.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(HERE, "..", "template-manifest.json"), "utf8"));
const norm = (p) => p.replaceAll("\\", "/").replace(/\/+$/, "");

// The live per-project state files, at their LEGACY locations (what an
// un-migrated project still has on disk).
const LIVE_LEGACY_FILES = [
  P.SCOPE_STATE,
  P.ACTIVE_TRACK,
  P.FEATURE_VERIFY,
  P.GAME_PILLARS,
  P.DESIGN_LOG,
  P.RECONCILE_PENDING,
  P.RECONCILE_SEEN,
  P.ONBOARDING_REPORT,
  P.COST_LEDGER,
  P.ART_DIRECTION,
  P.ART_ETHOS_OVERRIDE,
  P.TASTE_APPROVED,
  P.ASSET_SOURCES,
  P.RUN_LOG,
  P.MILESTONES,
  P.HARNESS_INSIGHTS,
  P.HARNESS_INSIGHTS_PROCESSED,
  P.COMPANION_DECISIONS,
  P.COMPANION_REPLIES,
  P.COMPANION_AGENT_EVENTS,
  P.COMPANION_CURSOR,
  P.SESSION_NOTES,
].map((p) => norm(P.legacyOf(p)));

const LEGACY_DIR_ROOTS = [...Object.values(P.LEGACY_DIRS).map(norm)];

test("no managed path lives under .playdreams/var/ (state is never overwritten on update)", () => {
  const managed = [...(manifest.managed.directories || []), ...(manifest.managed.files || [])];
  for (const p of managed) {
    const n = norm(p);
    assert.ok(
      n !== P.VAR_DIR && !n.startsWith(P.VAR_DIR + "/"),
      `managed path must not be under ${P.VAR_DIR}: ${p}`,
    );
  }
});

test("removeIfPresent never deletes a legacy state dir root or a live state file", () => {
  const protectedSet = new Set([...LEGACY_DIR_ROOTS, ...LIVE_LEGACY_FILES]);
  for (const p of manifest.managed.removeIfPresent || []) {
    assert.ok(
      !protectedSet.has(norm(p)),
      `removeIfPresent must not list a legacy state dir/live file: ${p}`,
    );
  }
});
