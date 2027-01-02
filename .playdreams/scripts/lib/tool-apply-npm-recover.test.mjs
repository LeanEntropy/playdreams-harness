// Crash recovery and rollback of the npm-mcp update against REAL package trees (lib/tool-apply-
// fixtures.mjs npmWorld: npm-pack'd fixtures, real offline npm): a process killed mid-install is
// discarded by recover (the dead holder's lock broken), one killed after activation is resumed
// forward, a post-activation failure rolls back, and a rollback that itself fails → rollback-failed.
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "./env-child.mjs";
import { offlineNpmEnv } from "./npm-fixtures.mjs";
import { spawnEnvForTests } from "./test-tmp.mjs";
import { npmWorld } from "./tool-apply-fixtures.mjs";
import { recoverCommand } from "./tool-currency-cli.mjs";
import { listTxns } from "./tool-txn.mjs";

const EXT = ".playdreams/mcp-external";
let W;
let C7;
const ver = (...a) => W.ver(...a);
const specFor = (p) => W.specFor(p);
const run = (...a) => W.run(...a);
const plan = (...a) => W.plan(...a);
const project = (o) => W.project(o);

before(() => {
  W = npmWorld("tool-apply-npm-rec-");
  C7 = W.C7;
});

const DRIVER = (lib) => `
import { applyCommand } from ${JSON.stringify(pathToFileURL(join(lib, "tool-currency-cli.mjs")).href)};
import { runNpm } from ${JSON.stringify(pathToFileURL(join(lib, "mcp-external.mjs")).href)};
const [root, id, spec] = process.argv.slice(2);
await applyCommand(root, id, { print: () => {}, specFor: () => spec, npm: (a, o) => runNpm(a, { ...o, env: process.env }) });
`;
function crashAt(root, p, point) {
  const lib = fileURLToPath(new URL(".", import.meta.url));
  const d = join(W.T, `driver-${++W.n}.mjs`);
  writeFileSync(d, DRIVER(lib));
  const env = {
    ...offlineNpmEnv(join(W.T, "npm-cache"), spawnEnvForTests()),
    PLAYDREAMS_TXN_CRASH_AT: point,
  };
  return spawnSync(process.execPath, [d, root, p.id, specFor(p)], {
    env,
    encoding: "utf8",
    timeout: 120_000,
  });
}

test("killed mid-install (npm done, not yet checked) → recover discards the staged tree: failed, lock broken", async () => {
  const root = project();
  const p = plan(root, "4.5.0");
  assert.equal(crashAt(root, p, "before:checking").status, 86);
  assert.ok(
    existsSync(join(root, ".playdreams/var/tool-currency/update.lock")),
    "the dead holder's lock is left",
  );
  const j0 = listTxns(root).at(-1);
  assert.equal(
    j0.state,
    "installing",
    "the crash came after npm ran, before the next step was recorded",
  );
  assert.equal(j0.outcome, null);
  const out = [];
  assert.equal(await recoverCommand(root, { print: (s) => out.push(s) }), 1);
  const j = listTxns(root).at(-1);
  assert.equal(j.outcome, "failed");
  assert.ok(!existsSync(join(root, EXT, "trees", j.id)));
  assert.equal(ver(root), "3.2.3");
});

test("killed after activation → recover resumes forward to pending-restart", async () => {
  const root = project();
  assert.equal(crashAt(root, plan(root, "4.5.0"), "before:verifying").status, 86);
  await recoverCommand(root, { print: () => {} });
  assert.equal(listTxns(root).at(-1).outcome, "pending-restart");
  assert.equal(ver(root), "4.5.0");
});

test("a post-activation failure rolls back to the previous tree; a broken previous tree → rollback-failed with manual steps", async () => {
  const root = project();
  const bad = () => ({ ok: false, failedCheck: "activate", reason: "simulated" });
  const r = await run(root, plan(root, "4.5.0").id, { postActivate: bad });
  assert.equal(r.j.outcome, "rolled-back");
  assert.equal(ver(root), "3.2.3");
  const root2 = project();
  const breakPrev = (rt) => {
    rmSync(join(rt, EXT, "node_modules", C7), { recursive: true, force: true });
    return bad();
  };
  const r2 = await run(root2, plan(root2, "4.5.0").id, { postActivate: breakPrev });
  assert.equal(r2.j.outcome, "rollback-failed");
  assert.equal(r2.code, 1);
  assert.match(r2.text, /Restore by hand:\n\s+1\. Edit \.playdreams\/mcp-external\/active\.json/);
  assert.match(r2.text, /npm install @upstash\/context7-mcp@3\.2\.3 --save-exact/);
});
