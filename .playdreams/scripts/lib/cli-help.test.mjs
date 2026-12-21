// The `--help` contract helper (insights A01). The end-to-end sweep over every indexed CLI is
// cli-help-contract.test.mjs; this file pins the pieces it relies on.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { harnessEntry, headerUsage, helpRequested, ownsHelp } from "./cli-help.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const SCRIPTS = fileURLToPath(new URL("..", import.meta.url));

test("harnessEntry: a relative entry resolves (either slash style); tests and foreign files do not count", () => {
  const cwd = process.cwd().replaceAll("\\", "/");
  assert.equal(harnessEntry(".playdreams/scripts/x.mjs"), `${cwd}/.playdreams/scripts/x.mjs`);
  if (process.platform === "win32")
    assert.equal(harnessEntry(".playdreams\\scripts\\x.mjs"), `${cwd}/.playdreams/scripts/x.mjs`);
  assert.equal(harnessEntry("/r/.playdreams/scripts/x.test.mjs"), null);
  assert.equal(harnessEntry("/r/.playdreams/hooks/x.mjs"), null);
  assert.equal(harnessEntry(undefined), null);
});

test("helpRequested: --help and -h before a `--`; what follows belongs to the forwarded command", () => {
  assert.equal(helpRequested(["--help"]), true);
  assert.equal(helpRequested(["x", "-h"]), true);
  assert.equal(helpRequested(["--root", "d", "--", "node", "x.mjs", "--help"]), false);
  assert.equal(helpRequested(["--helpful"]), false);
  assert.equal(helpRequested([]), false);
});

test("ownsHelp: a quoted token or runner-cli defers; a backtick mention in prose does not", () => {
  assert.equal(ownsHelp('if (argv.includes("--help")) usage();'), true);
  assert.equal(ownsHelp("a === '-h'"), true);
  assert.equal(ownsHelp('import { guardRunnerCli } from "./lib/runner-cli.mjs";'), true);
  assert.equal(ownsHelp("const doc = 'see the `--help` output';"), false);
  assert.equal(ownsHelp("// run with --help"), false);
  const shim = 'import("./x-cli.mjs").then((m) => m.runCli());';
  assert.equal(
    ownsHelp(shim, () => 'a === "--help"'),
    true,
  );
  assert.equal(
    ownsHelp(shim, () => ""),
    false,
  );
});

test("headerUsage: the first comment block, after a shebang, the stamp and imports", () => {
  const src = [
    "#!/usr/bin/env node",
    'import "./lib/script-run.mjs";',
    'import x from "node:fs";',
    "// thing — does a thing.",
    "//   node thing.mjs --flag",
    "",
    "// a later block",
    "const y = 1;",
  ].join("\n");
  assert.equal(headerUsage(src), "thing — does a thing.\n  node thing.mjs --flag");
  assert.equal(headerUsage("/**\n * starred header\n */\nconst a = 1;"), "starred header");
  assert.equal(headerUsage("const a = 1;\n// not a header"), "");
});

test("-h on a stamped CLI prints its header usage and exits 0, before the script body runs", () => {
  const cwd = makeTempDir("cli-help-h-");
  const out = execFileSync(process.execPath, [join(SCRIPTS, "capability-matrix.mjs"), "-h"], {
    windowsHide: true,
    cwd,
    env: spawnEnvForTests(),
    encoding: "utf8",
  });
  assert.match(out, /^usage: node \.playdreams\/scripts\/capability-matrix\.mjs/);
  assert.match(out, /intake honesty ledger/);
});
