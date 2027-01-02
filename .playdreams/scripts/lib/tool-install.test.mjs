// `tool-currency.mjs install` against REAL npm, offline: fixture packages packed with `npm pack`,
// installed from local `file:` tarballs; the registry is an injected fetchFn serving packuments whose
// dist.integrity is the fixture tarball's. Covers: resolve first (a global install is used, the
// local copy pruned), restore of a record, prune of an unneeded tool, the newest version past the
// release age, min/knownBad as info only, the one-shot probe report, integrity-first, a no-op
// repeat, the lock and the dev-repo guard. Offline + the version-free lint: tool-install-offline.
import assert from "node:assert/strict";
import nodeFs, { cpSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../tool-currency.mjs";
import { resolveExternal } from "./local-pkg.mjs";
import { readJson, writeJson } from "./mcp-external.mjs";
import { tarballIntegrity, writeNpmShim } from "./npm-fixtures.mjs";
import { externalProject, npmWorld } from "./tool-apply-fixtures.mjs";
import { acquireUpdateLock } from "./update-lock.mjs";

const EXT = ".playdreams/mcp-external";
const C7 = "@upstash/context7-mcp";
const NOW = Date.parse("2026-11-07T12:00:00Z");
const ago = (d) => new Date(NOW - d * 86_400_000).toISOString();
let W;
const WIN = process.platform === "win32";

/** A packument for `pkg`: [[version, daysAgo, integrity?]] (integrity defaults to the tarball's). */
const packument = (pkg, rows) => ({
  versions: Object.fromEntries(
    rows.map(([v, , i]) => [
      v,
      { dist: { integrity: i ?? tarballIntegrity(W.tgz[`${pkg}@${v}`]) } },
    ]),
  ),
  time: Object.fromEntries(rows.map(([v, d]) => [v, ago(d)])),
});
const registry = (docs) => async (url) => {
  const doc = docs[decodeURIComponent(url.split("/").pop())];
  return doc ? { ok: true, status: 200, json: async () => doc } : { ok: false, status: 404 };
};
// 4.7.0 (postinstall marker) is 20 days old but its packument integrity is WRONG unless overridden.
const C7_DOC = () =>
  packument(C7, [
    ["3.2.3", 90],
    ["4.5.0", 30],
    ["4.6.0", 2],
  ]); // 4.6.0 is too young
/** A global bin dir (sibling layout) providing figma-developer-mcp and gopeak, so only context7 is local. */
function globals(extra = []) {
  const bin = W.globalsDir ?? W.mkGlobals();
  const dir = join(W.T, `g${++W.n}`);
  cpSync(bin, dir, { recursive: true });
  for (const [pkg, name, v] of extra) shim(dir, pkg, name, v);
  return WIN ? { PATH: dir, PATHEXT: ".CMD" } : { PATH: dir };
}
function shim(dir, pkg, name, version) {
  const d = join(dir, "node_modules", ...pkg.split("/"));
  writeJson(nodeFs, join(d, "package.json"), { name: pkg, version, bin: { [name]: "cli.js" } });
  writeFileSync(join(d, "cli.js"), "");
  writeNpmShim(dir, name, `node_modules/${pkg}/cli.js`);
}
const project = (cfg = {}) => {
  const root = join(W.T, `p${++W.n}`);
  writeJson(nodeFs, join(root, ".playdreams/config.json"), cfg);
  return root;
};
const pass = async () => ({ status: "pass", ok: true });
async function install(
  root,
  { env, args = [], fetchFn = registry({ [C7]: C7_DOC() }), probe = pass } = {},
) {
  const out = [];
  const code = await main(["install", ...args], {
    root,
    print: (s) => out.push(s),
    now: NOW,
    fetchFn,
    applyOpts: { npm: W.npm, specFor: W.specFor, env: env ?? globals(), probe },
  });
  return { code, text: out.join("\n") };
}
const ver = (root, pkg = C7) => resolveExternal(pkg, null, { root })?.version ?? null;
const record = (root) => readJson(nodeFs, join(root, EXT, "resolved.json"));

before(() => {
  W = npmWorld("tool-install-");
  W.mkGlobals = () => {
    W.globalsDir = join(W.T, "globals");
    shim(W.globalsDir, "figma-developer-mcp", "figma-developer-mcp", "0.14.0");
    // At the security floor, with its extraDeps (ws): a healthy global install (lib/tool-health).
    shim(W.globalsDir, "gopeak", "gopeak", "2.4.1");
    writeJson(nodeFs, join(W.globalsDir, "node_modules", "ws", "package.json"), { name: "ws" });
    return W.globalsDir;
  };
});

test("new: the newest stable version past the release age; min and bounded knownBad are info only", async () => {
  const root = project();
  writeJson(nodeFs, join(root, ".playdreams/tool-compat.json"), {
    serial: 1,
    tools: {
      context7: {
        min: "5.0.0",
        knownBad: [{ range: ">=4.5.0 <4.5.1", os: "*", capability: "c", reason: "flaky" }],
      },
    },
  });
  const r = await install(root);
  assert.equal(r.code, 0, r.text);
  assert.equal(ver(root), "4.5.0", "4.6.0 is younger than 7 days: skipped for the next newest");
  assert.match(
    r.text,
    /context7: installed 4\.5\.0 — 4\.5\.0 is below the harness minimum 5\.0\.0/,
  );
  assert.match(r.text, /in a known-bad range \(c\): flaky/);
  assert.match(r.text, /figma-developer-mcp: found global 0\.14\.0/);
  const rec = record(root);
  assert.deepEqual([rec.context7.from, rec.context7.version], ["local", "4.5.0"]);
  assert.equal(rec.context7.integrity, tarballIntegrity(W.tgz[`${C7}@4.5.0`]));
  assert.deepEqual(rec["figma-developer-mcp"], {
    from: "global",
    version: "0.14.0",
    record: "version-only",
  });

  // A repeat is a no-op: nothing activated, resolved.json not rewritten, npm never called.
  const active = readFileSync(join(root, EXT, "active.json"), "utf8");
  const mtime = statSync(join(root, EXT, "resolved.json")).mtimeMs;
  const calls = W.npm.calls.length;
  const again = await install(root);
  assert.equal(again.code, 0);
  assert.match(again.text, /context7: found local 4\.5\.0/);
  assert.equal(readFileSync(join(root, EXT, "active.json"), "utf8"), active);
  assert.equal(statSync(join(root, EXT, "resolved.json")).mtimeMs, mtime);
  assert.equal(W.npm.calls.length, calls);
  W.installed = root;
});

test("resolve first: a clone whose lock records context7, installed globally, restores nothing and prunes it", async () => {
  const root = join(W.T, `clone${++W.n}`);
  cpSync(W.installed, root, { recursive: true });
  const active = readJson(nodeFs, join(root, EXT, "active.json")).tree;
  rmSync(join(root, EXT, active, "node_modules"), { recursive: true, force: true });
  const calls = W.npm.calls.length;
  const r = await install(root, { env: globals([[C7, "context7-mcp", "4.9.0"]]) });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /context7: found global 4\.9\.0/);
  assert.match(r.text, /pruned @upstash\/context7-mcp: satisfied by global/);
  assert.doesNotMatch(r.text, /restored|installed 4/);
  const tree = join(root, EXT, readJson(nodeFs, join(root, EXT, "active.json")).tree);
  assert.equal(readJson(nodeFs, join(tree, "package.json")).dependencies[C7], undefined);
  assert.ok(!existsSync(join(tree, "node_modules", ...C7.split("/"))), "no local copy beside it");
  assert.deepEqual(record(root).context7, {
    from: "global",
    version: "4.9.0",
    record: "version-only",
  });
  assert.ok(
    W.npm.calls.slice(calls).every((c) => c.args[0] !== "ci"),
    "never npm ci",
  );
});

test("a record of global context7@v on a machine without it installs v locally", async () => {
  const root = project();
  writeJson(nodeFs, join(root, EXT, "resolved.json"), {
    context7: { from: "global", version: "3.2.3" },
  });
  const r = await install(root);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /context7: restored 3\.2\.3/);
  assert.equal(ver(root), "3.2.3", "the recorded version, not the newest");
  assert.equal(record(root).context7.from, "local");
});

test("restore: a lock-recorded tool with no node_modules comes back at its exact version + integrity", async () => {
  const root = project();
  externalProject(root, { [C7]: W.specFor({ pkg: C7, version: "3.2.3" }) }, W.npm);
  const lock = readJson(nodeFs, join(root, EXT, "package-lock.json")).packages[
    `node_modules/${C7}`
  ];
  rmSync(join(root, EXT, "node_modules"), { recursive: true, force: true });
  const r = await install(root);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /context7: restored 3\.2\.3/);
  const tree = join(root, EXT, readJson(nodeFs, join(root, EXT, "active.json")).tree);
  const now = readJson(nodeFs, join(tree, "package-lock.json")).packages[`node_modules/${C7}`];
  assert.deepEqual([now.version, now.integrity], [lock.version, lock.integrity]);
  assert.equal(ver(root), "3.2.3");
});

test("prune: a Godot project's lock still holding unity-mcp-cli ends with none of it", async () => {
  const root = project({ engine: "godot" });
  externalProject(
    root,
    { "unity-mcp-cli": W.specFor({ pkg: "unity-mcp-cli", version: "0.72.1" }) },
    W.npm,
  );
  const r = await install(root, { env: globals([[C7, "context7-mcp", "4.9.0"]]) });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /pruned unity-mcp-cli: not needed/);
  const tree = join(root, EXT, readJson(nodeFs, join(root, EXT, "active.json")).tree);
  assert.equal(
    readJson(nodeFs, join(tree, "package.json")).dependencies["unity-mcp-cli"],
    undefined,
  );
  assert.equal(
    readJson(nodeFs, join(tree, "package-lock.json")).packages["node_modules/unity-mcp-cli"],
    undefined,
  );
  assert.ok(!existsSync(join(tree, "node_modules/unity-mcp-cli")));
  assert.equal(record(root)["unity-mcp-cli"], undefined, "a Godot project gets no unity-mcp-cli");
});

test("probe report is informational: an exit, a newer protocol, a timeout or a missing tool never uninstalls", async () => {
  const cases = [
    [
      { status: "fail", ok: false, failedCheck: "probe:init", reason: "probe:init: exited" },
      /context7: installed 4\.5\.0 — warning: probe:init — probe:init: exited/,
      "4.5.0",
    ],
    [
      {
        status: "fail",
        ok: false,
        failedCheck: "probe:init",
        reason: "probe:init: server speaks protocol 2027-01-01",
        protocolVersion: "2027-01-01",
      },
      /installed 4\.5\.0 — warning: probe:init — .*\(server protocol 2027-01-01\)/,
      "4.5.0",
    ],
    [
      { status: "fail", ok: false, failedCheck: "probe:init", reason: "probe:init: timed out" },
      /installed 4\.5\.0 — warning: probe:init — probe:init: timed out/,
      "4.5.0",
    ],
    [
      {
        status: "fail",
        ok: false,
        failedCheck: "probe:tools",
        reason: "probe:tools: missing: query-docs",
      },
      /context7: installed 4\.5\.0 — warning: probe:tools/,
      "4.5.0",
    ],
    [
      { status: "unverifiable", ok: false, reason: "FIGMA_PAT not set" },
      /context7: installed 4\.5\.0 — unprobed: FIGMA_PAT not set/,
      "4.5.0",
    ],
  ];
  for (const [verdict, line, want] of cases) {
    const root = project();
    const r = await install(root, { probe: async () => verdict });
    assert.match(r.text, line);
    assert.equal(ver(root), want);
  }
});

test("integrity first: a mismatch is never installed and runs no package code (no npm rebuild)", async () => {
  const root = project();
  const doc = packument(C7, [
    ["4.5.0", 30],
    ["4.7.0", 20, "sha512-wrong"],
  ]);
  rmSync(W.marker, { force: true });
  const r = await install(root, { fetchFn: registry({ [C7]: doc }) });
  assert.equal(r.code, 2);
  assert.match(r.text, /context7: not installed — integrity mismatch/);
  assert.ok(!existsSync(W.marker), "the postinstall never ran");
  assert.equal(ver(root), null);
});

test("the update lock is held; the harness dev repo refuses without --allow-dev-repo", async () => {
  const root = project();
  // Another live process holds it (this process would re-enter its own lock).
  const l = acquireUpdateLock(root, { holder: "someone", pid: process.ppid });
  assert.equal((await install(root)).code, 1);
  l.release();
  const dev = project();
  nodeFs.mkdirSync(join(dev, "harness-dev"), { recursive: true });
  writeFileSync(join(dev, "harness-dev/_harness-dev.md"), "");
  const r = await install(dev);
  assert.equal(r.code, 1);
  assert.match(r.text, /install refused: this is the harness dev repo/);
});

test("GREP: tool-install never runs `npm ci` and never npx", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const f of ["tool-install.mjs", "tool-install-pick.mjs", "tool-install-stage.mjs"]) {
    const src = readFileSync(join(here, f), "utf8");
    assert.doesNotMatch(src, /["'`]ci["'`]/, `${f}: npm ci`);
    assert.doesNotMatch(src, /\bnpx\b/, `${f}: npx`);
  }
});
