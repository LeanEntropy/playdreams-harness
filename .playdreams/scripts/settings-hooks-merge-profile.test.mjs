// @policy-exempt: settings-merge behaviour over two fixture projects; the full suite runs it
// settings-hooks-merge with an install profile, over the REAL shipped settings: the art profile's
// settings are authoritative for an art project (a full-harness entry goes, a lost art entry comes
// back with its execution mode), and a full project drops dead art-dispatcher wiring.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { hookFileOf, mergeSettingsHooksFile } from "./settings-hooks-merge.mjs";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => JSON.parse(readFileSync(join(SRC, rel), "utf8"));
const entry = (file, extra = {}) => ({
  type: "command",
  command: `node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/${file}"`,
  timeout: 10000,
  ...extra,
});
function project(settings) {
  const root = makeTempDir("profile-merge-");
  const p = join(root, ".claude/settings.json");
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(settings, null, 2)}\n`);
  return { root, p, now: () => JSON.parse(readFileSync(p, "utf8")) };
}
const files = (s) =>
  Object.values(s.hooks).flatMap((gs) =>
    gs.flatMap((g) => g.hooks.map((e) => hookFileOf(e.command))),
  );

test("art: authoritative — a full-harness entry is removed, a dropped art entry restored exactly", () => {
  const art = read(".playdreams/profiles/art/settings.json");
  const custom = structuredClone(art);
  custom.env = { MINE: "1" };
  custom.hooks.Stop[0].hooks = custom.hooks.Stop[0].hooks.filter(
    (e) => hookFileOf(e.command) !== "studio-rewake.mjs",
  );
  custom.hooks.Stop[0].hooks.push(entry("stop-dispatch.mjs"));
  const { p, now } = project(custom);
  const r = mergeSettingsHooksFile({ sourceRoot: SRC, targetPath: p, profile: "art" });
  assert.equal(r.status, "merged");
  const s = now();
  assert.deepEqual(s.env, { MINE: "1" }, "user keys kept");
  assert.ok(!files(s).includes("stop-dispatch.mjs"), "the full Stop dispatcher is not art wiring");
  const rewake = s.hooks.Stop[0].hooks.find((e) => hookFileOf(e.command) === "studio-rewake.mjs");
  assert.equal(rewake.asyncRewake, true);
  assert.equal(
    mergeSettingsHooksFile({ sourceRoot: SRC, targetPath: p, profile: "art" }).status,
    "in-sync",
  );
});

test("full: art-dispatcher wiring left from the art profile is dead wiring and is removed", () => {
  const full = read(".claude/settings.json");
  full.hooks.PreToolUse[0].hooks.push(entry("art-pretool-dispatch.mjs"));
  const { p, now } = project(full);
  const r = mergeSettingsHooksFile({ sourceRoot: SRC, targetPath: p, profile: "full" });
  assert.equal(r.status, "merged");
  assert.ok(!files(now()).includes("art-pretool-dispatch.mjs"));
  assert.ok(files(now()).includes("pretool-dispatch.mjs"));
});
