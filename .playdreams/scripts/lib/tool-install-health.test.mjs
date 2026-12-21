// @policy-exempt: unit test of install on temp fixture trees; it reads only the shipped mcp-external/package.json
// `tool-currency.mjs install` repairs what the health check finds (plan M1.3, E2/E3): a broken or
// unsafe install is not "found" — it is restored, or freshly installed past the security floor —
// and a broken or unsafe global install is never "satisfied elsewhere". Real npm, OFFLINE, on
// fixture tarballs in temp dirs; never the real mcp-external tree.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import nodeFs, { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../tool-currency.mjs";
import { TOOLS } from "../tool-registry.mjs";
import { resolveInstalled } from "./local-pkg.mjs";
import { readJson, writeJson } from "./mcp-external.mjs";
import { offlineRunner, packFixtures } from "./npm-fixtures.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";
import { absSpec, externalProject } from "./tool-apply-fixtures.mjs";
import { toolHealth } from "./tool-health.mjs";
import { BOX, brokenBoxTree, globalShimEnv, hoistedTree, put } from "./tool-health-fixtures.mjs";

const REPO = resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const EXT = ".playdreams/mcp-external";
const C7 = "@upstash/context7-mcp";
const FIGMA = "figma-developer-mcp";
const NOW = Date.parse("2026-11-23T12:00:00Z");
const IDS = ["context7", "gopeak", FIGMA];
const GITIGNORE = `node_modules/
/${EXT}/trees/
/${EXT}/resolved.json
/${EXT}/active.json
/${EXT}/package-lock.json
`;
let W;
const savedExtra = TOOLS.gopeak.extraDeps;

before(() => {
  const T = makeTempDir("install-health-");
  const fx = (name, version) => ({ name, version, bin: [name.split("/").pop()] });
  const tgz = packFixtures(T, [
    { ...fx(C7, "4.4.4"), bin: ["context7-mcp"] },
    fx("gopeak", "2.3.8"),
    fx("gopeak", "2.4.1"),
    fx(FIGMA, "0.13.2"),
    { name: "ws", version: "8.18.3", bin: [] },
  ]);
  const spec = (pkg, v) => absSpec(tgz[`${pkg}@${v}`]);
  // gopeak's ws comes from a fixture tarball here (the registry spec would go online).
  TOOLS.gopeak.extraDeps = { ws: spec("ws", "8.18.3") };
  W = { T, n: 0, tgz, spec, npm: offlineRunner(join(T, "npm-cache")) };
  W.specFor = (p) => spec(p.pkg, p.version);
});
after(() => {
  TOOLS.gopeak.extraDeps = savedExtra;
});

// GitHub releases for gopeak: 2.4.1 (30 days old, digest of the fixture tarball) and its download.
const RELEASE_URL =
  "https://github.com/HaD0Yun/Doyunha-Gopeak/releases/download/v2.4.1/gopeak-2.4.1.tgz";
const fetchFn = async (url) => {
  const bytes = readFileSync(W.tgz["gopeak@2.4.1"]);
  if (url.startsWith("https://api.github.com/repos/HaD0Yun/Doyunha-Gopeak/releases")) {
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const asset = { name: "gopeak-2.4.1.tgz", digest, browser_download_url: RELEASE_URL };
    const rel = { tag_name: "v2.4.1", published_at: new Date(NOW - 30 * 864e5).toISOString() };
    return { ok: true, status: 200, json: async () => [{ ...rel, assets: [asset] }] };
  }
  if (url === RELEASE_URL)
    return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(bytes).buffer };
  return { ok: false, status: 404 };
};

const project = () => {
  const root = join(W.T, `p${++W.n}`);
  writeJson(nodeFs, join(root, ".playdreams/config.json"), { engine: "godot" });
  return root;
};
async function install(root, { env = { PATH: "" }, args = [] } = {}) {
  const out = [];
  const code = await main(["install", ...args], {
    root,
    print: (s) => out.push(s),
    now: NOW,
    fetchFn,
    applyOpts: { npm: W.npm, specFor: W.specFor, env, probe: async () => ({ status: "pass" }) },
  });
  return { code, text: out.join("\n") };
}
const healthOf = (root, id, env = { PATH: "" }) => {
  const { hit } = resolveInstalled(TOOLS[id].pkg, TOOLS[id].bin, { root, env });
  return { hit, ...toolHealth(TOOLS[id], hit) };
};
const git = (cwd, ...a) => {
  const r = spawnSync("git", a, {
    windowsHide: true,
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...spawnEnvForTests(), GIT_CONFIG_NOSYSTEM: "1" },
  });
  assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
/** Every file under `dir` → its size + mtime (what "writes nothing" compares). */
const snapshot = (dir) =>
  readdirSync(dir, { recursive: true })
    .map((f) => join(dir, String(f)))
    .filter((p) => statSync(p).isFile())
    .map((p) => `${p}|${statSync(p).size}|${statSync(p).mtimeMs}`)
    .sort();

test("the broken box tree, in a git repo: install stages, every tool ends ok, the tree stays clean", async () => {
  const root = project();
  const ext = externalProject(
    root,
    {
      [C7]: W.spec(C7, "4.4.4"),
      gopeak: W.spec("gopeak", "2.3.8"),
      [FIGMA]: W.spec(FIGMA, "0.13.2"),
      ws: W.spec("ws", "8.18.3"),
    },
    W.npm,
  );
  // The box: the shipped versionless manifest, the lock still naming the tools, deps gone.
  const shipped = readFileSync(join(REPO, EXT, "package.json"));
  nodeFs.writeFileSync(join(ext, "package.json"), shipped);
  for (const t of Object.values(BOX)) {
    const p = join(ext, "node_modules", ...t.name.split("/"), "package.json");
    const pj = readJson(nodeFs, p);
    put(p, { ...pj, dependencies: Object.fromEntries(t.missing.map((d) => [d, "^1.0.0"])) });
  }
  put(join(root, ".gitignore"), GITIGNORE);
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "box");
  for (const id of IDS) assert.notEqual(healthOf(root, id).status, "ok", `${id} starts broken`);

  const r = await install(root);
  assert.equal(r.code, 0, r.text);
  assert.match(
    r.text,
    /context7: install broken \(missing @modelcontextprotocol\/node.*\[local\] — repairing/,
  );
  assert.match(r.text, /gopeak 2\.3\.8 is below the security floor 2\.4\.1.*\[local\] — repairing/);
  assert.match(r.text, /context7: restored 4\.4\.4/);
  assert.match(r.text, /figma-developer-mcp: restored 0\.13\.2/);
  assert.match(r.text, /gopeak: installed 2\.4\.1/);
  const active = readJson(nodeFs, join(root, EXT, "active.json")).tree;
  assert.match(active, /^trees[\\/]/, "staged into trees/<id>");
  for (const id of IDS) {
    const h = healthOf(root, id);
    assert.equal(h.status, "ok", `${id}: ${h.reasons}`);
    assert.equal(h.hit.from, "mcp-external");
  }
  assert.equal(healthOf(root, "gopeak").hit.version, "2.4.1");
  assert.deepEqual(readFileSync(join(ext, "package.json")), shipped, "tracked manifest untouched");
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("a healthy tree: install writes nothing (after the first record) and runs no npm", async () => {
  const root = project();
  hoistedTree(root);
  const calls = W.npm.calls.length;
  const first = await install(root);
  assert.equal(first.code, 0, first.text);
  for (const id of IDS) assert.match(first.text, new RegExp(`${id}: found local`));
  assert.doesNotMatch(first.text, /repair/);
  assert.ok(!nodeFs.existsSync(join(root, EXT, "trees")), "nothing staged");
  const before = snapshot(join(root, EXT));
  const again = await install(root);
  assert.equal(again.code, 0);
  assert.deepEqual(snapshot(join(root, EXT)), before);
  assert.equal(W.npm.calls.length, calls);
});

test("an unsafe global gopeak: a safe local copy is installed, kept by the prune step, and chosen", async () => {
  const root = project();
  externalProject(root, { gopeak: W.spec("gopeak", "2.4.1"), ws: W.spec("ws", "8.18.3") }, W.npm);
  rmSync(join(root, EXT, "node_modules"), { recursive: true, force: true });
  const prefix = makeTempDir("install-health-global-");
  for (const [pkg, bin, v] of [
    ["gopeak", "gopeak", "2.4.0"],
    [C7, "context7-mcp", "4.4.4"],
    [FIGMA, FIGMA, "0.13.2"],
  ]) {
    const d = join(prefix, "node_modules", ...pkg.split("/"));
    put(join(d, "package.json"), { name: pkg, version: v, bin: { [bin]: "cli.js" } });
    put(join(d, "cli.js"), "");
    globalShimEnv(prefix, bin, `node_modules/${pkg}/cli.js`);
  }
  const env = globalShimEnv(prefix, "gopeak", "node_modules/gopeak/cli.js");
  put(join(prefix, "node_modules", "ws", "package.json"), { name: "ws", version: "8.18.3" });
  assert.equal(healthOf(root, "gopeak", env).status, "unsafe");

  const r = await install(root, { env });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /gopeak 2\.4\.0 is below the security floor.*\[global\] — repairing/);
  assert.match(r.text, /context7: found global 4\.4\.4/);
  assert.match(r.text, /gopeak: restored 2\.4\.1/);
  assert.doesNotMatch(r.text, /pruned gopeak/);
  const h = healthOf(root, "gopeak", env);
  assert.deepEqual([h.hit.from, h.hit.version, h.status], ["mcp-external", "2.4.1", "ok"]);
});

test("--dry-run prints would restore for a broken tool and changes nothing", async () => {
  const root = project();
  brokenBoxTree(root, { gopeak: "2.4.1" });
  const before = snapshot(join(root, EXT));
  const r = await install(root, { args: ["--dry-run"] });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /context7: install broken .*— would repair/);
  assert.match(r.text, /context7: would restore 4\.4\.4/);
  assert.match(r.text, /gopeak: would restore 2\.4\.1/);
  assert.doesNotMatch(r.text, /found local/);
  assert.deepEqual(snapshot(join(root, EXT)), before);
});
