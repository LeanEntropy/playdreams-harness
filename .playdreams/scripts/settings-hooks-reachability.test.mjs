// @policy-test skip: ^REACHABILITY \(b\)
// REACHABILITY: every hook that settings.json names is wired from .claude/settings.json after an
// install — on a stock seed AND on a customized one. settings.json is a copy-if-absent seed, so
// before the hook merge a customized copy (every real project) silently missed any hook entry
// added after its install. Real fs, real install(), no mocks: a mock fs cannot prove wiring.
//
// HARNESS-REPO-ONLY (harness-dev/ marker) — needs the real harness tree as the source.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { install } from "./install-into.mjs";
import { smallSource } from "./lib/prepared-project-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { hookFileOf, SETTINGS_REL } from "./settings-hooks-merge.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const isHarnessRepo = existsSync(join(REPO_ROOT, "harness-dev"));
const HOOKS_DIR = join(REPO_ROOT, ".playdreams", "hooks");

const readJson = (root, rel) => JSON.parse(readFileSync(join(root, rel), "utf8"));
const stock = () => readJson(REPO_ROOT, SETTINGS_REL);

// The wiring a settings.json expresses: every harness hook entry as [event, matcher, file, if].
function wiring(settings) {
  const out = new Set();
  for (const [event, groups] of Object.entries(settings.hooks ?? {}))
    for (const g of groups)
      for (const e of g.hooks ?? []) {
        const file = hookFileOf(e.command);
        if (file) out.add(JSON.stringify([event, g.matcher ?? "", file, e.if ?? ""]));
      }
  return out;
}

// Entrypoints = the hook files the stock settings.json references (dispatchers fan out to the
// rest — hook-wiring.test.mjs covers that transitive layer on the repo side).
function stockEntrypoints() {
  const files = new Set();
  for (const key of wiring(stock())) files.add(JSON.parse(key)[2]);
  return [...files].sort();
}

// The cut-down source with every entrypoint; that a full install delivers each shipped hook file is in
// install-customization-smoke.test.mjs.
const source = () => smallSource(...stockEntrypoints().map((f) => `.playdreams/hooks/${f}`));

const missingWiring = (target) => [...wiring(stock())].filter((k) => !wiring(target).has(k));

test("REACHABILITY: every hook entrypoint the stock settings.json references exists on disk", (t) => {
  if (!isHarnessRepo) return t.skip("installed project — needs the harness tree");
  const files = stockEntrypoints();
  assert.ok(files.length >= 5, `expected a real set of entrypoints, got ${files.length}`);
  const ghosts = files.filter((f) => !existsSync(join(HOOKS_DIR, f)));
  assert.deepEqual(ghosts, [], `settings.json references hook files that do not ship: ${ghosts}`);
});

test("REACHABILITY (a): a stock seed — every shipped hook is wired after install", (t) => {
  if (!isHarnessRepo) return t.skip("installed project — needs the harness tree");
  const proj = makeTempDir("pd-reach-stock-");
  const report = install({ sourceRoot: source(), targetRoot: proj, includeCodeTemplates: false });
  assert.ok(report.copied.includes(SETTINGS_REL), "first install seeds settings.json");
  assert.equal(report.settingsHooks, null, "a freshly seeded file has nothing to merge");
  assert.deepEqual(missingWiring(readJson(proj, SETTINGS_REL)), []);
  for (const f of stockEntrypoints())
    assert.ok(existsSync(join(proj, ".playdreams", "hooks", f)), `${f} installed`);
});

test("REACHABILITY (b): a customized seed — update merges the wiring, keeps the user's file", (t) => {
  if (!isHarnessRepo) return t.skip("installed project — needs the harness tree");
  const proj = makeTempDir("pd-reach-custom-");
  install({ sourceRoot: source(), targetRoot: proj, includeCodeTemplates: false });
  const path = join(proj, SETTINGS_REL);

  // Customize like a real project: user env + permissions + a user hook; reorder Stop before
  // PreToolUse with an OLDER pretool-dispatch (timeout 5000); drop every log-knowledge group
  // (a feature that shipped after this install); add a stale entry to a hook that no longer ships.
  const s = readJson(proj, SETTINGS_REL);
  const userHook = { type: "command", command: "node scripts/my-project-lint.mjs", timeout: 3000 };
  const stale = {
    type: "command",
    command: 'node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/retired-gate.mjs"',
  };
  const pre = s.hooks.PreToolUse.find((g) =>
    g.hooks.some((e) => /pretool-dispatch/.test(e.command)),
  );
  pre.hooks[0] = { ...pre.hooks[0], timeout: 5000 };
  const custom = {
    env: { ...s.env, MY_PROJECT_FLAG: "1" },
    permissions: { allow: [...s.permissions.allow, "Bash(my-tool:*)"] },
    hooks: {
      Stop: s.hooks.Stop,
      PreToolUse: [{ matcher: "Bash", hooks: [userHook, stale] }, ...s.hooks.PreToolUse],
      PostToolUse: s.hooks.PostToolUse.filter(
        (g) => !g.hooks.some((e) => /log-knowledge/.test(e.command)),
      ),
      PreCompact: s.hooks.PreCompact,
      SessionStart: s.hooks.SessionStart,
    },
    model: "opus",
  };
  writeFileSync(path, `${JSON.stringify(custom, null, 4)}\n`);
  assert.ok(missingWiring(custom).length > 0, "the fixture is really missing wiring");

  // The update (install() over an existing tree).
  const report = install({ sourceRoot: source(), targetRoot: proj, includeCodeTemplates: false });
  // Upstream did not change since the recorded merge base, so the user's file is kept (keptLocal).
  assert.ok(report.keptLocal.includes(SETTINGS_REL), "the user's file is kept against its base");
  assert.equal(report.settingsHooks?.status, "merged");
  const ops = report.settingsHooks.changes.map((c) => c.op);
  assert.ok(ops.includes("add") && ops.includes("update") && ops.includes("remove"), ops.join());

  const after = readJson(proj, SETTINGS_REL);
  assert.deepEqual(missingWiring(after), [], "every shipped hook is wired");
  // User-owned keys and the user's hook: byte-identical.
  for (const k of ["env", "permissions", "model"])
    assert.equal(JSON.stringify(after[k]), JSON.stringify(custom[k]), `${k} untouched`);
  assert.equal(Object.keys(after).join(), Object.keys(custom).join(), "key order kept");
  // The user's event order is kept; an event that shipped after this install (e.g. SubagentStop)
  // is appended, never dropped.
  const newEvents = Object.keys(stock().hooks).filter((e) => !(e in custom.hooks));
  assert.equal(
    Object.keys(after.hooks).join(),
    [...Object.keys(custom.hooks), ...newEvents].join(),
    "event order",
  );
  const bash = after.hooks.PreToolUse.find((g) => g.matcher === "Bash");
  assert.deepEqual(bash.hooks, [userHook], "user hook kept, stale harness entry gone");
  assert.equal(readFileSync(path, "utf8").includes("retired-gate.mjs"), false);
  assert.match(readFileSync(path, "utf8"), /^\{\n {4}"env"/, "4-space indent preserved");
  const preAfter = after.hooks.PreToolUse.find((g) =>
    g.hooks.some((e) => /pretool-dispatch/.test(e.command)),
  );
  assert.equal(preAfter.hooks[0].timeout, stock().hooks.PreToolUse[0].hooks[0].timeout, "updated");

  // Second update: nothing to do, and the file is byte-stable.
  const bytes = readFileSync(path, "utf8");
  const again = install({ sourceRoot: source(), targetRoot: proj, includeCodeTemplates: false });
  assert.equal(again.settingsHooks?.status, "in-sync");
  assert.equal(readFileSync(path, "utf8"), bytes);

  // --dry-run on a drifted file reports without writing.
  writeFileSync(path, bytes.replace('"timeout": 30', '"timeout": 5000'));
  const dry = install({
    sourceRoot: source(),
    targetRoot: proj,
    includeCodeTemplates: false,
    dryRun: true,
  });
  assert.equal(dry.settingsHooks?.status, "merged");
  assert.equal(dry.settingsHooks.written, false);
  assert.ok(readFileSync(path, "utf8").includes('"timeout": 5000'), "dry-run wrote nothing");
});
