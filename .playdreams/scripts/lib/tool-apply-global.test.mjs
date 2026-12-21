// The GLOBAL npm-cli update (codex) against real npm with an ISOLATED global prefix (never the user's
// real global tree) and the registry unreachable: success (kept, the used surface checked), a broken
// surface → the rollback reinstall needs the network → rollback-failed with the manual steps.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { before, test } from "node:test";
import { spawnSyncCmd } from "./env-child.mjs";
import { runNpm } from "./mcp-external.mjs";
import { offlineNpmEnv, packFixtures, tarballIntegrity } from "./npm-fixtures.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { absSpec, cliSource, fixturePlan } from "./tool-apply-fixtures.mjs";
import { applyCommand } from "./tool-currency-cli.mjs";
import { listTxns } from "./tool-txn.mjs";

const PKG = "@openai/codex";
let T;
let tgz;
let env;
const HELP = ["exec", "--version"];
const EXEC_HELP = ["--model", "--dangerously-bypass-approvals-and-sandbox"];
const npm = (args, opts = {}) => runNpm(args, { ...opts, env });
const codexVersion = (root) =>
  String(
    spawnSyncCmd("codex", ["--version"], { env, cwd: root, encoding: "utf8" }).stdout ?? "",
  ).trim();

before(() => {
  T = makeTempDir("tool-apply-global-");
  tgz = packFixtures(T, [
    {
      name: PKG,
      version: "0.164.0",
      bin: ["codex"],
      source: cliSource("codex-cli 0.164.0", HELP, { sub: { exec: EXEC_HELP } }),
    },
    {
      name: PKG,
      version: "0.167.0",
      bin: ["codex"],
      source: cliSource("codex-cli 0.167.0", HELP, { sub: { exec: EXEC_HELP } }),
    },
    {
      name: PKG,
      version: "0.168.0",
      bin: ["codex"],
      source: cliSource("codex-cli 0.168.0", HELP, { sub: { exec: ["--model"] } }),
    },
  ]);
  const prefix = join(T, "prefix");
  mkdirSync(prefix, { recursive: true });
  const bin = process.platform === "win32" ? prefix : join(prefix, "bin");
  env = { ...offlineNpmEnv(join(T, "npm-cache")), npm_config_prefix: prefix };
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  env[pathKey] = `${bin}${delimiter}${env[pathKey]}`;
  const r = npm(["install", "-g", absSpec(tgz[`${PKG}@0.164.0`]), "--no-audit", "--no-fund"], {
    cwd: T,
  });
  assert.ok(r.ok, r.output);
});

const URL_OF = (v) => `https://registry.npmjs.org/@openai/codex/-/codex-${v}.tgz`;
const plan = (root, version, extra = {}) =>
  fixturePlan(root, {
    tool: "codex",
    class: "npm-cli",
    name: "codex",
    pkg: PKG,
    bin: "codex",
    global: true,
    from: "0.164.0",
    version,
    integrity: tarballIntegrity(tgz[`${PKG}@${version}`]),
    tarball: URL_OF(version),
    ...extra,
  });
// The registry stub: each tarball URL serves the fixture tarball's bytes (or `served` overrides).
const registry =
  (served = {}) =>
  async (url) => {
    const v = /codex-(.+)\.tgz$/.exec(url)?.[1];
    const file = tgz[`${PKG}@${served[v] ?? v}`];
    if (!file) return { ok: false, status: 404 };
    return { ok: true, status: 200, arrayBuffer: async () => readFileSync(file) };
  };
const run = async (root, id, fetchFn = registry()) => {
  const out = [];
  const code = await applyCommand(root, id, { print: (s) => out.push(s), npm, env, fetchFn });
  return { code, text: out.join("\n"), j: listTxns(root).at(-1) };
};

test("global: npm install -g of exactly the plan, --version and the used --help surface → kept", async () => {
  const root = makeTempDir("proj-");
  assert.match(codexVersion(root), /0\.164\.0/);
  const r = await run(root, plan(root, "0.167.0").id);
  assert.equal(r.j.outcome, "kept", r.text);
  assert.match(codexVersion(root), /0\.167\.0/);
});

test("global: a dropped flag fails the surface; the offline reinstall of the previous version → rollback-failed", async () => {
  const root = makeTempDir("proj-");
  const r = await run(root, plan(root, "0.168.0").id);
  assert.equal(r.j.failedCheck, "cli:surface");
  assert.equal(r.j.outcome, "rollback-failed");
  assert.equal(r.code, 1);
  assert.match(r.text, /needs the network/);
  assert.match(
    r.text,
    /1\. From a folder outside any project, run: npm install -g @openai\/codex@0\.164\.0/,
  );
});

test("global: a tampered tarball is refused before npm runs; no integrity is never kept", async () => {
  const root = makeTempDir("proj-");
  const before = codexVersion(root);
  const t = await run(root, plan(root, "0.168.0").id, registry({ "0.168.0": "0.164.0" }));
  assert.equal(t.j.outcome, "failed");
  assert.equal(t.j.failedCheck, "integrity");
  assert.match(t.j.reason, /differs from the plan/);
  assert.equal(codexVersion(root), before, "nothing installed");
  const u = await run(root, plan(root, "0.167.0", { integrity: null }).id);
  assert.equal(u.j.outcome, "failed");
  assert.notEqual(u.j.outcome, "kept");
  assert.equal(codexVersion(root), before);
});
