// The Unity plugin + paired CLI JOINT transaction with fixtures: a real Unity-shaped project (Packages/
// manifest.json + packages-lock.json + Library/PackageCache), the CLI tree installed by real offline
// npm, and a fixture editor adapter that "resolves" the manifest the way Unity would (or refuses to).
// Covers: closed editor → pending-verify, then resume to kept; a loaded-version mismatch → joint
// rollback (manifest, lock and CLI pointer together); the gate cache invalidated; rollback-failed.
// Real-editor verification is NOT here (it needs a real Unity project).
import assert from "node:assert/strict";
import nodeFs, { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";
import { resolveExternal } from "./local-pkg.mjs";
import { readJson, writeJson } from "./mcp-external.mjs";
import { offlineRunner, packFixtures, tarballIntegrity } from "./npm-fixtures.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { absSpec, cliSource, externalProject, fixturePlan } from "./tool-apply-fixtures.mjs";
import { GATE_CACHE, setManifestDep } from "./tool-apply-unity.mjs";
import { applyCommand, recoverCommand } from "./tool-currency-cli.mjs";
import { listTxns } from "./tool-txn.mjs";

const PLUGIN = "com.ivanmurzak.unity.mcp";
const CMDS = ["run-tool", "wait-for-ready", "status", "--version"];
let T;
let tgz;
let npm;
let n = 0;
const MANIFEST = `{\n    "dependencies": {\n        "com.unity.ugui": "2.0.0",\n        "${PLUGIN}": "0.77.0"\n    },\n    "scopedRegistries": [\n        { "name": "OpenUPM", "url": "https://package.openupm.com", "scopes": ["com.ivanmurzak"] }\n    ]\n}\n`;
const cliVer = (root) => resolveExternal("unity-mcp-cli", null, { root })?.version ?? null;

before(() => {
  T = makeTempDir("tool-apply-unity-");
  tgz = packFixtures(T, [
    { name: "unity-mcp-cli", version: "0.72.1", source: cliSource("0.72.1", CMDS) },
    { name: "unity-mcp-cli", version: "1.7.0", source: cliSource("1.7.0", CMDS) },
  ]);
  npm = offlineRunner(join(T, "npm-cache"));
});

function project() {
  const root = join(T, `p${++n}`);
  writeJson(nodeFs, join(root, ".playdreams/config.json"), { engine: "unity", gameDir: "." });
  externalProject(root, { "unity-mcp-cli": absSpec(tgz["unity-mcp-cli@0.72.1"]) }, npm);
  mkdirSync(join(root, "Packages"), { recursive: true });
  writeFileSync(join(root, "Packages/manifest.json"), MANIFEST);
  writeJson(nodeFs, join(root, "Packages/packages-lock.json"), {
    dependencies: { [PLUGIN]: { version: "0.77.0", source: "registry" } },
  });
  mkdirSync(join(root, `Library/PackageCache/${PLUGIN}@0.77.0`), { recursive: true });
  mkdirSync(join(root, GATE_CACHE, ".."), { recursive: true });
  writeFileSync(join(root, GATE_CACHE), "{}");
  return root;
}

/** A fixture editor: on wait-for-ready it resolves the manifest version into the lock + cache. */
function editor(root, { open = true, resolves = true, gate = true, validate = true } = {}) {
  const e = {
    open,
    calls: [],
    async isOpen() {
      return e.open;
    },
    async sameProject() {
      return true;
    },
    async waitForReady() {
      e.calls.push("ready");
      const m = readFileSync(join(root, "Packages/manifest.json"), "utf8");
      const v = new RegExp(`"${PLUGIN}"\\s*:\\s*"([^"]+)"`).exec(m)[1];
      if (e.resolves) {
        writeJson(nodeFs, join(root, "Packages/packages-lock.json"), {
          dependencies: { [PLUGIN]: { version: v, source: "registry" } },
        });
        mkdirSync(join(root, `Library/PackageCache/${PLUGIN}@${v}`), { recursive: true });
      }
      return { ok: true };
    },
    async gate() {
      e.calls.push(`gate:cache=${existsSync(join(root, GATE_CACHE))}`);
      return gate ? { ok: true } : { ok: false, reason: "contract-mismatch" };
    },
    async validate() {
      return validate ? { ok: true } : { ok: false, reason: "2 console error(s)" };
    },
    resolves,
  };
  return e;
}
const plan = (root) =>
  fixturePlan(root, {
    tool: "unity-plugin",
    class: "upm",
    name: "Unity MCP plugin",
    pkg: PLUGIN,
    from: "0.77.0",
    version: "1.7.0",
    integrity: null,
    cli: {
      tool: "unity-mcp-cli",
      pkg: "unity-mcp-cli",
      bin: "unity-mcp-cli",
      version: "1.7.0",
      integrity: tarballIntegrity(tgz["unity-mcp-cli@1.7.0"]),
    },
  });
const opts = (ed) => ({
  npm,
  editor: ed,
  specFor: (p) => absSpec(tgz[`${p.pkg}@${p.version}`]),
  resolveTimeoutMs: 50,
  pollMs: 1,
});
const apply = async (root, ed) => {
  const out = [];
  const code = await applyCommand(root, plan(root).id, { print: (s) => out.push(s), ...opts(ed) });
  return { code, text: out.join("\n"), j: listTxns(root).at(-1) };
};

test("setManifestDep changes only the version string", () => {
  const out = setManifestDep(MANIFEST, PLUGIN, "1.7.0");
  assert.equal(out, MANIFEST.replace(`"${PLUGIN}": "0.77.0"`, `"${PLUGIN}": "1.7.0"`));
  assert.equal(setManifestDep(MANIFEST, "com.nope", "1"), null);
});

// Live 6000.3 editor + plugin 1.7.1 (2026-12-02): an unfocused editor never re-read the edited
// manifest, and wait-for-ready answered at once, so the one lock check read 1.7.1 → rolled back.
test("an open editor is asked to resolve, and the lock is polled until the target loads → kept", async () => {
  const root = project();
  const ed = editor(root, { resolves: false });
  const wait = ed.waitForReady;
  let polls = 0;
  ed.resolve = async () => {
    ed.calls.push("resolve");
    return { ok: true };
  };
  ed.waitForReady = async () => {
    polls++;
    // Package Manager lands the new version a few polls after Client.Resolve().
    ed.resolves = ed.calls.includes("resolve") && polls >= 3;
    return wait();
  };
  const r = await apply(root, ed);
  assert.equal(r.j.outcome, "kept", r.text);
  assert.equal(ed.calls[0], "resolve");
  assert.ok(polls >= 3);
  assert.equal(cliVer(root), "1.7.0");
});

test("a failed resolve request rolls back with unity:resolve", async () => {
  const root = project();
  const ed = editor(root);
  ed.resolve = async () => ({ ok: false, reason: "csharp-exec: timeout" });
  const r = await apply(root, ed);
  assert.equal(r.j.failedCheck, "unity:resolve");
  assert.equal(readFileSync(join(root, "Packages/manifest.json"), "utf8"), MANIFEST);
});

test("closed editor → pending-verify after the manifest edit (CLI staged, not active); resume → kept", async () => {
  const root = project();
  const ed = editor(root, { open: false });
  const r = await apply(root, ed);
  assert.equal(r.j.outcome, "pending-verify", r.text);
  assert.equal(r.code, 0);
  assert.match(r.text, /Open the Unity project/);
  assert.match(
    readFileSync(join(root, "Packages/manifest.json"), "utf8"),
    /"com\.ivanmurzak\.unity\.mcp": "1\.7\.0"/,
  );
  assert.equal(cliVer(root), "0.72.1", "the CLI is not activated before the plugin is verified");
  assert.ok(existsSync(join(root, GATE_CACHE)), "nothing invalidated yet");
  // A second apply is refused while one waits.
  const again = await apply(root, ed);
  assert.match(again.text, /pending-verify update of unity-plugin must be recovered first/);
  // Still closed: recover keeps waiting.
  await recoverCommand(root, { print: () => {}, ...opts(ed) });
  assert.equal(listTxns(root).at(-1).outcome, "pending-verify");
  ed.open = true;
  const out = [];
  assert.equal(
    await recoverCommand(root, { print: (s) => out.push(s), ...opts(ed) }),
    0,
    out.join("\n"),
  );
  const j = listTxns(root).find((t) => t.id === r.j.id);
  assert.equal(j.outcome, "kept");
  assert.equal(cliVer(root), "1.7.0");
  assert.ok(ed.calls.includes("gate:cache=false"), "the gate re-ran on an invalidated cache");
});

test("loaded-version mismatch → joint rollback: manifest, lock and CLI pointer restored together", async () => {
  const root = project();
  const lockBefore = readFileSync(join(root, "Packages/packages-lock.json"), "utf8");
  const activeBefore = readJson(nodeFs, join(root, ".playdreams/mcp-external/active.json"));
  const ed = editor(root, { resolves: false });
  const r = await apply(root, ed);
  assert.equal(r.j.failedCheck, "plugin:loaded");
  assert.match(
    r.j.reason,
    /packages-lock\.json resolved com\.ivanmurzak\.unity\.mcp to 0\.77\.0, not 1\.7\.0/,
  );
  assert.equal(r.j.outcome, "rolled-back");
  assert.equal(readFileSync(join(root, "Packages/manifest.json"), "utf8"), MANIFEST);
  assert.equal(readFileSync(join(root, "Packages/packages-lock.json"), "utf8"), lockBefore);
  assert.deepEqual(
    readJson(nodeFs, join(root, ".playdreams/mcp-external/active.json")),
    activeBefore,
  );
  assert.equal(cliVer(root), "0.72.1");
});

test("a gate failure after the CLI switch rolls back the CLI pointer and invalidates the gate cache", async () => {
  const root = project();
  const ed = editor(root, { gate: false });
  const r = await apply(root, ed);
  assert.equal(r.j.failedCheck, "mcp-wrap:gate");
  assert.equal(r.j.outcome, "rolled-back");
  assert.equal(cliVer(root), "0.72.1");
  assert.ok(!existsSync(join(root, GATE_CACHE)), "the gate cache is invalidated");
  assert.equal(readFileSync(join(root, "Packages/manifest.json"), "utf8"), MANIFEST);
});

test("the previous plugin does not load after the rollback → rollback-failed with manual steps", async () => {
  const root = project();
  const ed = editor(root, { validate: false });
  // After the forward resolve, the editor stops resolving: the restored 0.77.0 never re-loads.
  const wait = ed.waitForReady;
  let calls = 0;
  ed.waitForReady = async () => {
    calls++;
    if (calls > 1) {
      writeJson(nodeFs, join(root, "Packages/packages-lock.json"), {
        dependencies: { [PLUGIN]: { version: "1.7.0" } },
      });
      return { ok: true };
    }
    return wait();
  };
  const r = await apply(root, ed);
  assert.equal(r.j.failedCheck, "unity-validate");
  assert.equal(r.j.outcome, "rollback-failed");
  assert.match(r.text, /Restore by hand:/);
  assert.match(r.text, /let Package Manager resolve com\.ivanmurzak\.unity\.mcp@0\.77\.0/);
});
