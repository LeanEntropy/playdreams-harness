// The mcp-external migration installs integrity-first and resolve-first (real npm offline):
// `--ignore-scripts`, every carried package checked against the old lock's version + integrity,
// and only then `npm rebuild`; a mismatch runs no package code. A legacy package a global install
// already satisfies is never materialised in mcp-external. `--no-tools` reaches no install path.
import assert from "node:assert/strict";
import nodeFs, { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { install } from "../install-into.mjs";
import { toolFlags } from "./install-tools-step.mjs";
import { resolveExternal } from "./local-pkg.mjs";
import { readJson, writeJson } from "./mcp-external.mjs";
import { beforeCopy, readJournal } from "./mcp-external-migrate.mjs";
import { writeNpmShim } from "./npm-fixtures.mjs";
import { npmWorld } from "./tool-apply-fixtures.mjs";

const C7 = "@upstash/context7-mcp";
const MS = ".playdreams/mcp-servers";
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const WIN = process.platform === "win32";
let W;

/** A pre-split project: context7 `version` installed (scripts on, as it was) in mcp-servers. */
function legacy(version) {
  const root = join(W.T, `m${++W.n}`);
  writeJson(nodeFs, join(root, MS, "package.json"), {
    name: "s",
    private: true,
    dependencies: { [C7]: W.specFor({ pkg: C7, version }) },
  });
  const r = W.npm(["install", "--no-audit", "--no-fund"], { cwd: join(root, MS) });
  assert.ok(r.ok, r.output);
  rmSync(W.marker, { force: true }); // the fixture's postinstall ran at setup; start clean
  return root;
}

before(() => {
  W = npmWorld("mcp-ext-migrate-safety-");
});

test("an integrity mismatch against the old lock runs no package script and stays pending", () => {
  const root = legacy("4.7.0");
  const lockP = join(root, MS, "package-lock.json");
  const lock = readJson(nodeFs, lockP);
  lock.packages[`node_modules/${C7}`].integrity = "sha512-tampered";
  writeJson(nodeFs, lockP, lock);
  const j = beforeCopy({ root, npm: W.npm, env: { PATH: "" } });
  assert.equal(j.state, "pending");
  assert.match(j.pendingReason, /integrity mismatch .* no package code ran/);
  assert.ok(!existsSync(W.marker), "the postinstall never ran");
  assert.ok(
    W.npm.calls.filter((c) => c.cwd?.includes(root)).every((c) => c.args[0] !== "rebuild"),
    "npm rebuild never ran",
  );
});

test("a legacy declaration a newer GLOBAL install satisfies is not materialised in mcp-external", () => {
  const root = legacy("3.2.3");
  const bin = join(W.T, `g${++W.n}`);
  const d = join(bin, "node_modules", ...C7.split("/"));
  writeJson(nodeFs, join(d, "package.json"), {
    name: C7,
    version: "4.9.0",
    bin: { "context7-mcp": "cli.js" },
  });
  writeFileSync(join(d, "cli.js"), "");
  writeNpmShim(bin, "context7-mcp", `node_modules/${C7}/cli.js`);
  const env = WIN ? { PATH: bin, PATHEXT: ".CMD" } : { PATH: bin };
  const j = beforeCopy({ root, npm: W.npm, env });
  assert.equal(j.snapshot[C7].carry, false);
  assert.match(j.snapshot[C7].skip, /satisfied by global/);
  assert.equal(resolveExternal(C7, null, { root }), null, "no old local copy hides the global");
  const pj = readFileSync(join(root, ".playdreams/mcp-external/package.json"), "utf8");
  assert.doesNotMatch(pj, /context7/);
});

test("--no-tools reaches no external-tool install path (the migration does not run)", () => {
  assert.deepEqual(toolFlags(["x", "--no-tools"]), { noTools: true, migrateExternal: false });
  assert.deepEqual(toolFlags(["x"]), { noTools: false, migrateExternal: undefined });
  const root = legacy("3.2.3");
  const report = install({
    sourceRoot: REPO,
    targetRoot: root,
    includeCodeTemplates: false,
    migrateExternal: toolFlags(["--no-tools"]).migrateExternal,
  });
  assert.equal(report.mcpExternal.state, "none");
  assert.equal(readJournal(root), null, "no migration journal: nothing was installed");
  assert.equal(resolveExternal(C7, null, { root }), null);
});
