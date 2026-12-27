// Going back to a release whose installer does not protect studio-plugins/ (v1.211.0 and older)
// would overwrite an edited studio file. The running updater stops before any write instead.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { switchEngine } from "../engine-switch.mjs";
import * as installInto from "../install-into.mjs";
import * as mcpBuild from "../mcp-build.mjs";
import { runUpdate } from "../update-harness.mjs";
import { editedStudioFiles, studioDowngradeStop } from "./studio-downgrade-guard.mjs";
import { get, put, STUDIO, studioSource, text, treeBytes } from "./studio-protect-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const MAIN = `${STUDIO}/client/main.js`;
const GLB = `${STUDIO}/fixtures/lantern.glb`;
const PROTECTED = installInto.MANAGED_HASH_SCOPES;
const OLD = PROTECTED.filter((s) => s !== ".playdreams/studio-plugins/");

function setup() {
  const older = studioSource({
    version: "1.0.0",
    edits: { "client/tint.js": (t) => `${t}\n//\n` },
  });
  const now = studioSource({ version: "2.0.0", previous: [older] });
  const root = makeTempDir("studio-down-");
  installInto.install({ sourceRoot: now, targetRoot: root });
  return { older, root };
}
// The updater's own scratch folder (git-ignored) is not project content.
const projectBytes = (root) =>
  Object.fromEntries(
    Object.entries(treeBytes(root)).filter(([rel]) => !rel.startsWith(".playdreams/var/tmp/")),
  );
const edit = (root) => put(root, MAIN, `${text(root, MAIN)}\n// mine\n`);

test("only a file whose bytes no release shipped counts as edited", () => {
  const { older, root } = setup();
  const list = () => editedStudioFiles({ root, sourceRoot: older });
  assert.deepEqual(list(), [], "stock, and newer than the source");
  put(root, `${STUDIO}/client/my-page.js`, "export {};\n");
  put(root, `${MAIN}.harness-new`, "x");
  mkdirSync(join(root, STUDIO, "node_modules"), { recursive: true });
  writeFileSync(join(root, STUDIO, "node_modules/a.js"), "x");
  assert.deepEqual(list(), [], "your own new file is not overwritten; a sidecar is not an edit");
  edit(root);
  put(root, GLB, Buffer.concat([get(root, GLB), Buffer.from([0xff])]));
  assert.deepEqual(list(), [MAIN, GLB].sort());
});

test("without its own stock hashes, any file that differs from the source counts", () => {
  const { older, root } = setup();
  rmSync(join(root, installInto.STOCK_HASHES_PATH));
  assert.deepEqual(editedStudioFiles({ root, sourceRoot: older }), [`${STUDIO}/client/tint.js`]);
});

test("the stop names the files and the way out; a protecting installer is never stopped", () => {
  const { older, root } = setup();
  edit(root);
  const stop = (scopes) => studioDowngradeStop({ root, sourceRoot: older, scopes });
  assert.deepEqual(stop(PROTECTED), []);
  for (const scopes of [OLD, undefined]) {
    const lines = stop(scopes).join("\n");
    assert.match(lines, /STOPPED: nothing was changed/);
    assert.ok(lines.includes(MAIN));
    assert.match(lines, /copy your edits/i);
    assert.match(lines, /restore the stock files/);
  }
});

// The real updater over a source whose installer lacks the scope; `installs` counts its runs.
function olderInstaller() {
  const calls = [];
  const importFn = async (url) =>
    url.endsWith("mcp-build.mjs")
      ? mcpBuild
      : {
          ...installInto,
          MANAGED_HASH_SCOPES: OLD,
          install: (o) => {
            calls.push(o.dryRun);
            return installInto.install(o);
          },
        };
  return { calls, importFn };
}
const run = (root, source, extra) => {
  const lines = [];
  const { calls, importFn } = olderInstaller();
  return runUpdate({
    cwd: root,
    sourceFlag: source,
    allowUnsigned: true,
    log: (l) => lines.push(l),
    importFn,
    reconcileEnvFn: null,
    ...extra,
  }).then((r) => ({ r, calls, out: lines.join("\n") }));
};

for (const extra of [{}, { dryRun: true }, { force: true }])
  test(`the updater stops a downgrade over an edit before any write ${JSON.stringify(extra)}`, async () => {
    const { older, root } = setup();
    edit(root);
    const before = projectBytes(root);
    const { r, calls, out } = await run(root, older, extra);
    assert.equal(r.ok, false, out);
    assert.match(out, /STOPPED/);
    assert.ok(out.includes(MAIN));
    assert.deepEqual(calls, [], "the older installer never ran");
    assert.deepEqual(projectBytes(root), before, "no file changed");
  });

test("the updater goes on when nothing is edited", async () => {
  const { older, root } = setup();
  const { calls, out } = await run(root, older, { dryRun: true });
  assert.ok(calls.length, out);
  assert.doesNotMatch(out, /STOPPED/);
});

test("an engine switch from an older source stops the same way", async () => {
  const { older, root } = setup();
  put(root, ".playdreams/config.json", JSON.stringify({ engine: "web" }));
  edit(root);
  const before = projectBytes(root);
  const { calls, importFn } = olderInstaller();
  const r = await switchEngine({
    root,
    engine: "unity",
    engineVersion: "6",
    sourceFlag: older,
    allowUnsigned: true,
    noTools: true,
    importFn,
  });
  assert.equal(r.ok, false);
  assert.match(r.lines.join("\n"), /STOPPED/);
  assert.deepEqual(calls, []);
  assert.deepEqual(projectBytes(root), before);
});
