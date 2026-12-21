// @policy-test
// A5 — NO SHIPPED WRITER for the field-knowledge store. The general KB enters a project only by
// release; nothing a project runs may change a store file or the index. Capability first: every
// shipped CLI that touches knowledge runs against a fixture project and the store bytes + index must
// come out identical. Secondary tripwire: an allowlist of the modules that import the store reader or
// KNOWLEDGE_DIR (a new importer is a reviewed decision, not a convenience).
// The Wave C nomination/harvest CLIs are in CLIS.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..");
const STORE = ".playdreams/knowledge";

// Every shipped CLI that reads the store, with its args (the fixture root is appended).
const CLAIM =
  "Particle damping in Godot slows the whole velocity, so port a Unity dampen with damping 0 and a fitted gravity.";
const CLIS = [
  ["field-knowledge-schema.mjs", ["--check", "--root"]],
  ["field-knowledge-schema.mjs", ["--pending", "--root"]],
  // Wave C — project-side nomination: the outbox writer, its export, the harvest and /learn's CLI.
  // biome-ignore format: argv table
  ["knowledge-nominate.mjs", ["add", "--agent", "jen", "--kind", "pitfall", "--scope", "universal",
    "--engine", "godot", "--claim", CLAIM, "--evidence", "docs/staged.md#Particle damping", "--root"]],
  ["knowledge-nominate.mjs", ["list", "--root"]],
  [
    "knowledge-nominate.mjs",
    ["export", "--out", join(makeTempDir("fk-writers-out-"), "x.jsonl"), "--root"],
  ],
  ["knowledge-harvest.mjs", ["--root"]],
  ["lesson-propose.mjs", ["list", "--root"]],
  ["memory-replay.mjs", ["--agent", "civi", "--now", "2026-10-23", "--root"]],
  ["memory-replay.mjs", ["--agent", "jen", "--now", "2026-10-23", "--root"]],
  ["memory-replay.mjs", ["--agent", "dani", "--now", "2026-10-23", "--root"]],
];

/** rel -> bytes for every file under the fixture's store (index included). */
function snapshot(root) {
  const out = {};
  const walk = (abs) => {
    if (!existsSync(abs)) return;
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const p = join(abs, e.name);
      if (e.isDirectory()) walk(p);
      else out[relative(root, p).replaceAll("\\", "/")] = readFileSync(p).toString("base64");
    }
  };
  walk(join(root, STORE));
  return out;
}

/** A fixture project carrying the shipped store + index, a ledger and an outbox. */
function fixture() {
  const root = makeTempDir("fk-writers-");
  cpSync(join(REPO_ROOT, STORE), join(root, STORE), { recursive: true });
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put(
    ".playdreams/var/state/scope-state.json",
    JSON.stringify({ stage: "gdd", designIntent: { genre: "casual/puzzle/solitaire-mahjong" } }),
  );
  put(".playdreams/var/knowledge/outbox.jsonl", "");
  put("docs/staged.md", "# Notes\n\n## Harness Feedback\n\n### Particle damping\n\nMeasured.\n");
  return root;
}

/** Run `script args root`; returns the list of store paths whose bytes changed (or appeared/vanished). */
function storeChangesAfter(script, args) {
  const root = fixture();
  const before = snapshot(root);
  const r = spawnSync(process.execPath, [script, ...args, root], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
    timeout: 60_000,
  });
  assert.equal(r.error, undefined, `${script} spawned`);
  const after = snapshot(root);
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((k) => before[k] !== after[k]).sort();
}

test("every shipped knowledge CLI leaves the store and its index byte-identical", () => {
  assert.ok(existsSync(join(REPO_ROOT, STORE, "index.json")), "the shipped store has its index");
  for (const [cli, args] of CLIS)
    assert.deepEqual(storeChangesAfter(join(HERE, cli), args), [], `${cli} ${args.join(" ")}`);
});

test("the capability check catches a CLI that appends to a store file", () => {
  const bad = join(makeTempDir("fk-writers-bad-"), "appender.mjs");
  writeFileSync(
    bad,
    [
      'import { appendFileSync } from "node:fs";',
      'import { join } from "node:path";',
      "const root = process.argv.at(-1);",
      'appendFileSync(join(root, ".playdreams/knowledge/civi/universal/all.jsonl"), "{}\\n");',
    ].join("\n"),
  );
  assert.deepEqual(storeChangesAfter(bad, ["--root"]), [
    ".playdreams/knowledge/civi/universal/all.jsonl",
  ]);
});

// THE STORE'S IMPORTERS ARE AN ALLOWLIST (the harness-insights.test.mjs pattern).
const IMPORTER = /\bKNOWLEDGE_DIR\b|field-knowledge-store\.mjs/;
const EXPECTED = [
  ".playdreams/scripts/field-knowledge-schema.mjs", // --check: validates the store via the reader
  ".playdreams/scripts/field-knowledge.mjs", // selection: reads through the reader
  ".playdreams/scripts/lib/field-knowledge-record.mjs", // defines KNOWLEDGE_DIR
  ".playdreams/scripts/lib/field-knowledge-store.mjs", // the read-only reader
  ".playdreams/scripts/lib/knowledge-quarantine.mjs", // updater: moves UNLISTED files out
  ".playdreams/scripts/lib/knowledge-return.mjs", // return path: READS store + refusal feed, writes var/lessons only
  ".playdreams/scripts/lib/lesson-flags.mjs", // staging: C4 duplicate check, READ-only (readStore)
  ".playdreams/scripts/lib/replay-notes.mjs", // the skipped-files note from the reader (split out of memory-replay.mjs)
  "harness-dev/scripts/kb-apply.mjs", // maintainer: THE store writer, owner verdicts only (never ships)
  "harness-dev/scripts/kb-index.mjs", // maintainer: regenerates the index (never ships)
  "harness-dev/scripts/kb-provenance.mjs", // maintainer: resolves approvedVia (never ships)
];

/** `matches(text)` over every non-test module under the scanned dirs (repo-relative, sorted). */
function importersOf(root, matches) {
  const found = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && e.name !== "fixtures") walk(p);
        continue;
      }
      if (!e.name.endsWith(".mjs") || e.name.endsWith(".test.mjs")) continue;
      if (matches(readFileSync(p, "utf8"))) found.push(relative(root, p).replaceAll("\\", "/"));
    }
  };
  for (const d of [".playdreams/scripts", ".playdreams/hooks", "harness-dev/scripts"])
    walk(join(root, d));
  return found.sort();
}

test("only the allowlisted modules import the store reader or KNOWLEDGE_DIR", () => {
  // harness-dev/ never ships: in a game project only the shipped half of the list applies.
  const devPresent = existsSync(join(REPO_ROOT, "harness-dev", "scripts"));
  const expected = EXPECTED.filter((p) => devPresent || !p.startsWith("harness-dev/"));
  assert.deepEqual(
    importersOf(REPO_ROOT, (t) => IMPORTER.test(t)),
    expected,
    "a new module touches the field-knowledge store — add it here WITH its reason; the store has no shipped writer",
  );
});

test("the allowlist scan catches a new importer", () => {
  const root = makeTempDir("fk-writers-allow-");
  mkdirSync(join(root, ".playdreams/scripts/lib"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/scripts/sneaky.mjs"),
    'import { readStore } from "./lib/field-knowledge-store.mjs";\n',
  );
  writeFileSync(join(root, ".playdreams/scripts/fine.mjs"), "export const x = 1;\n");
  assert.deepEqual(
    importersOf(root, (t) => IMPORTER.test(t)),
    [".playdreams/scripts/sneaky.mjs"],
  );
});
