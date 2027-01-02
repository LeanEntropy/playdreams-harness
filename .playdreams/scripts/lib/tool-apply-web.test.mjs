// The game-owned web-dep update against a REAL prototype tree (fixture packages, real offline npm):
// success (kept, the set-aside tree dropped), a failing post-check (web-validate / web smoke are
// stubbed — no browser in tests) rolls back node_modules + package.json + lock, a busy dir is
// refused with nothing changed, and a crash mid-install is rolled back by recover.
import assert from "node:assert/strict";
import nodeFs, { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "./env-child.mjs";
import { resolve } from "./local-pkg.mjs";
import { writeJson } from "./mcp-external.mjs";
import { offlineNpmEnv, offlineRunner, packFixtures, tarballIntegrity } from "./npm-fixtures.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";
import { absSpec, fixturePlan } from "./tool-apply-fixtures.mjs";
import { applyCommand, recoverCommand } from "./tool-currency-cli.mjs";
import { listTxns } from "./tool-txn.mjs";

let T;
let tgz;
let npm;
let n = 0;
const ok = () => ({ ok: true });
const idle = async () => null;
const ver = (dir) => resolve("phaser", null, { tree: dir })?.version ?? null;
const specFor = (p) => absSpec(tgz[`${p.pkg}@${p.version}`]);

before(() => {
  T = makeTempDir("tool-apply-web-");
  tgz = packFixtures(T, [
    { name: "phaser", version: "4.2.0" },
    { name: "phaser", version: "4.2.1" },
  ]);
  npm = offlineRunner(join(T, "npm-cache"));
});

function project() {
  const root = join(T, `p${++n}`);
  const dir = join(root, "prototypes", "foo");
  writeJson(nodeFs, join(dir, "package.json"), {
    name: "foo",
    private: true,
    dependencies: { phaser: absSpec(tgz["phaser@4.2.0"]) },
  });
  assert.ok(npm(["install"], { cwd: dir }).ok);
  return { root, dir };
}
const plan = (root, version = "4.2.1", extra = {}) =>
  fixturePlan(root, {
    tool: "phaser",
    key: "phaser@prototypes/foo",
    class: "web-dep",
    name: "phaser",
    pkg: "phaser",
    where: "prototypes/foo",
    from: "4.2.0",
    version,
    integrity: tarballIntegrity(tgz[`phaser@${version}`]),
    ...extra,
  });
const run = async (root, id, opts = {}) => {
  const out = [];
  const code = await applyCommand(root, id, {
    print: (s) => out.push(s),
    npm,
    specFor,
    busy: idle,
    postChecks: ok,
    ...opts,
  });
  return { code, text: out.join("\n"), j: listTxns(root).at(-1) };
};

test("web-dep success: exact version installed in the game dir, set-aside tree removed → kept", async () => {
  const { root, dir } = project();
  const seen = [];
  const postChecks = (_r, d) => {
    seen.push(d);
    return ok();
  };
  const r = await run(root, plan(root).id, { postChecks });
  assert.equal(r.j.outcome, "kept", r.text);
  assert.equal(ver(dir), "4.2.1");
  assert.deepEqual(seen, [dir], "post-checks ran in the game dir");
  assert.match(
    JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).dependencies.phaser,
    /phaser-4\.2\.1\.tgz$/,
  );
  assert.deepEqual(
    readdirSync(dir).filter((f) => f.startsWith(".node_modules.prev-")),
    [],
  );
});

test("web-dep: a failing post-check renames node_modules back and restores package.json + lock", async () => {
  const { root, dir } = project();
  const pj = readFileSync(join(dir, "package.json"), "utf8");
  const lock = readFileSync(join(dir, "package-lock.json"), "utf8");
  const r = await run(root, plan(root).id, {
    postChecks: () => ({ ok: false, failedCheck: "web-smoke", reason: "smoke red" }),
  });
  assert.equal(r.j.outcome, "rolled-back");
  assert.equal(r.j.failedCheck, "web-smoke");
  assert.equal(ver(dir), "4.2.0");
  assert.equal(readFileSync(join(dir, "package.json"), "utf8"), pj);
  assert.equal(readFileSync(join(dir, "package-lock.json"), "utf8"), lock);
});

test("web-dep: refused while a dev server or Playwright run is live — nothing changes", async () => {
  const { root, dir } = project();
  const r = await run(root, plan(root).id, {
    busy: async () => "the dev server for this dir is running (pid 1)",
  });
  assert.equal(r.j.outcome, "failed");
  assert.equal(r.j.failedCheck, "busy");
  assert.equal(ver(dir), "4.2.0");
});

test("web-dep: an integrity mismatch rolls back", async () => {
  const { root, dir } = project();
  const r = await run(
    root,
    plan(root, "4.2.1", { integrity: tarballIntegrity(tgz["phaser@4.2.0"]) }).id,
  );
  assert.equal(r.j.failedCheck, "integrity");
  assert.equal(r.j.outcome, "rolled-back");
  assert.equal(ver(dir), "4.2.0");
});

test("web-dep: killed while installing → recover rolls back", async () => {
  const { root, dir } = project();
  const p = plan(root);
  const lib = fileURLToPath(new URL(".", import.meta.url));
  const d = join(T, `driver-${n}.mjs`);
  writeFileSync(
    d,
    `import { applyCommand } from ${JSON.stringify(pathToFileURL(join(lib, "tool-currency-cli.mjs")).href)};
const [root, id] = process.argv.slice(2);
await applyCommand(root, id, { print: () => {}, specFor: () => ${JSON.stringify(specFor(p))}, busy: async () => null, postChecks: () => ({ ok: true }) });`,
  );
  const env = {
    ...offlineNpmEnv(join(T, "npm-cache"), spawnEnvForTests()),
    PLAYDREAMS_TXN_CRASH_AT: "before:checking",
  };
  assert.equal(
    spawnSync(process.execPath, [d, root, p.id], { env, encoding: "utf8", timeout: 120_000 })
      .status,
    86,
  );
  assert.equal(ver(dir), "4.2.1", "the crash left the new tree in place");
  await recoverCommand(root, { print: () => {} });
  assert.equal(listTxns(root).at(-1).outcome, "rolled-back");
  assert.equal(ver(dir), "4.2.0");
  assert.ok(!existsSync(join(dir, `.node_modules.prev-${listTxns(root).at(-1).id}`)));
});
