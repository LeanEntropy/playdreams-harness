// `tool-currency.mjs install` on a Unity project (fixtures, real npm offline): a NEW unity-mcp-cli is
// the newest release past the release age — the plugin's major is NEVER a cap; a CLI (new or
// existing) on another major than the plugin gets one info line naming the joint offer, never a swap.
// FIXTURE-TESTED ONLY: the joint plugin/CLI update transaction has no real-Unity run yet (`plan
// unity-plugin` and VERSION.md say so); gate, validate, PlayMode smoke and capture ran on a real project.
import assert from "node:assert/strict";
import nodeFs, { writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";
import { main, UNITY_PENDING } from "../tool-currency.mjs";
import { resolveExternal } from "./local-pkg.mjs";
import { writeJson } from "./mcp-external.mjs";
import { tarballIntegrity, writeNpmShim } from "./npm-fixtures.mjs";
import { externalProject, npmWorld } from "./tool-apply-fixtures.mjs";
import { UNITY_VERIFIED } from "./unity-verified.mjs";

const CLI = "unity-mcp-cli";
const PLUGIN = "com.ivanmurzak.unity.mcp";
const NOW = Date.parse("2026-11-07T12:00:00Z");
const ago = (d) => new Date(NOW - d * 86_400_000).toISOString();
const WIN = process.platform === "win32";
let W;

const packument = () => {
  const rows = [
    ["0.72.1", 100],
    ["1.7.0", 40],
    ["1.8.0", 20],
  ];
  return {
    versions: Object.fromEntries(
      rows.map(([v]) => [v, { dist: { integrity: tarballIntegrity(W.tgz[`${CLI}@${v}`]) } }]),
    ),
    time: Object.fromEntries(rows.map(([v, d]) => [v, ago(d)])),
  };
};
const fetchFn = async (url) =>
  url.endsWith(`/${CLI}`)
    ? { ok: true, status: 200, json: async () => packument() }
    : { ok: false, status: 404 };
/** context7 and figma-developer-mcp provided globally, so the CLI is the only tool in play. */
function env() {
  const dir = join(W.T, `g${++W.n}`);
  for (const [pkg, bin] of [
    ["@upstash/context7-mcp", "context7-mcp"],
    ["figma-developer-mcp", "figma-developer-mcp"],
  ]) {
    const d = join(dir, "node_modules", ...pkg.split("/"));
    writeJson(nodeFs, join(d, "package.json"), {
      name: pkg,
      version: "9.0.0",
      bin: { [bin]: "cli.js" },
    });
    writeFileSync(join(d, "cli.js"), "");
    writeNpmShim(dir, bin, `node_modules/${pkg}/cli.js`);
  }
  return WIN ? { PATH: dir, PATHEXT: ".CMD" } : { PATH: dir };
}
function unity(plugin) {
  const root = join(W.T, `u${++W.n}`);
  writeJson(nodeFs, join(root, ".playdreams/config.json"), { engine: "unity", gameDir: "Game" });
  if (plugin)
    writeJson(nodeFs, join(root, "Game/Packages/packages-lock.json"), {
      dependencies: { [PLUGIN]: { version: plugin, source: "registry" } },
    });
  return root;
}
async function install(root) {
  const out = [];
  const code = await main(["install"], {
    root,
    print: (s) => out.push(s),
    now: NOW,
    fetchFn,
    applyOpts: { npm: W.npm, specFor: W.specFor, env: env() },
  });
  return { code, text: out.join("\n") };
}
const ver = (root) => resolveExternal(CLI, null, { root })?.version ?? null;

before(() => {
  W = npmWorld("tool-install-unity-");
});

test("with a plugin on another major: still the newest CLI past the release age, plus an info line", async () => {
  const root = unity("0.77.0");
  const r = await install(root);
  assert.equal(r.code, 0, r.text);
  assert.equal(ver(root), "1.8.0", "the plugin's major is never a cap");
  assert.match(
    r.text,
    /info: unity-mcp-cli 1\.8\.0 does not share a major with the Unity plugin 0\.77\.0\. It still runs/,
  );
});

test("with a same-major plugin: the newest CLI, no info line", async () => {
  const root = unity("1.2.0");
  const r = await install(root);
  assert.equal(ver(root), "1.8.0");
  assert.doesNotMatch(r.text, /does not share a major/);
});

test("with no plugin: the newest CLI past the release age (a surface gap is a warning, kept)", async () => {
  const root = unity(null);
  const r = await install(root);
  assert.equal(r.code, 0, r.text);
  assert.equal(ver(root), "1.8.0");
  assert.match(r.text, /unity-mcp-cli: installed 1\.8\.0 — warning: cli:surface/);
});

test("an EXISTING CLI on another major than the plugin gets the info line and is not replaced", async () => {
  const root = unity("1.7.0");
  externalProject(root, { [CLI]: W.specFor({ pkg: CLI, version: "0.72.1" }) }, W.npm);
  const calls = W.npm.calls.length;
  const r = await install(root);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /unity-mcp-cli: found local 0\.72\.1/);
  assert.match(
    r.text,
    /info: unity-mcp-cli 0\.72\.1 does not share a major with the Unity plugin 1\.7\.0\. It still runs; the joint update is offered by: tool-currency\.mjs plan unity-plugin/,
  );
  assert.equal(ver(root), "0.72.1");
  assert.equal(W.npm.calls.length, calls, "nothing installed or updated");
});

test("`plan unity-plugin` states what a real editor verified", async () => {
  const root = unity("0.77.0");
  const out = [];
  const offline = async () => {
    throw new Error("offline");
  };
  await main(["plan", "unity-plugin"], {
    root,
    print: (s) => out.push(s),
    now: NOW,
    fetchFn: offline,
  });
  assert.match(UNITY_VERIFIED, /joint update 1\.7\.1 \+ 0\.91\.0 → 2\.0\.1 \+ 2\.0\.1/);
  assert.match(UNITY_VERIFIED, /Close the editor before a plugin update/);
  assert.ok(out.join("\n").includes(`verified:    ${UNITY_VERIFIED}`), out.join("\n"));
  assert.equal(UNITY_PENDING, UNITY_VERIFIED, "the frozen U11 name still resolves");
});
