// Broken and unsafe installs are visible everywhere (plan M1.5, E2): the SessionStart part, the
// `status` table, preflight and the MCP launcher each act on the health state the same way, and a
// healthy tree adds nothing. Fixture trees in temp dirs — never the real mcp-external tree.
import assert from "node:assert/strict";
import cp from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { launch } from "../mcp-env-launch.mjs";
import { mcpExternalDeps } from "../preflight.mjs";
import { main, statusText } from "../tool-currency.mjs";
import { assessAll, dismiss, snooze, toolsSessionParts } from "../tool-currency-alerts.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import {
  brokenBoxTree,
  depAt,
  globalShimEnv,
  hoistedTree,
  nestedTree,
  pkgAt,
  put,
} from "./tool-health-fixtures.mjs";

const WIN = process.platform === "win32";
const NO_PATH = { PATH: "" };
const NOW = Date.parse("2026-11-23T12:00:00Z");
const project = (prefix, build) => {
  const root = makeTempDir(prefix);
  put(join(root, ".playdreams", "config.json"), { engine: "godot" });
  build?.(root);
  return root;
};
const box = () => project("surf-box-", (r) => brokenBoxTree(r));
const healthy = () => project("surf-ok-", (r) => hoistedTree(r));

/** Run `fn` with every child_process entry point throwing. */
function noSpawn(fn) {
  const names = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
  const saved = Object.fromEntries(names.map((n) => [n, cp[n]]));
  for (const n of names)
    cp[n] = () => {
      throw new Error(`spawned via ${n}`);
    };
  syncBuiltinESMExports();
  try {
    return fn();
  } finally {
    Object.assign(cp, saved);
    syncBuiltinESMExports();
  }
}

/** One launch through the real launcher with a stub spawn. → { spawned, err, lines, threw }. */
function launchPkg(root, pkgBin, osEnv = NO_PATH) {
  const spawned = [];
  const err = [];
  const spawnFn = (command, args) => {
    spawned.push({ command, args });
    return Object.assign(new EventEmitter(), { kill() {} });
  };
  const out = process.stdout.write;
  let stdout = 0;
  process.stdout.write = () => {
    stdout++;
    return true;
  };
  let threw = null;
  try {
    launch({
      argv: ["--pkg", pkgBin],
      root,
      osEnv,
      spawnFn,
      spawnCmdFn: spawnFn,
      stderr: { write: (s) => err.push(...s.trimEnd().split("\n")) },
    });
  } catch (e) {
    threw = e.message;
  } finally {
    process.stdout.write = out;
  }
  assert.equal(stdout, 0, "the launcher never writes stdout");
  return { spawned, lines: err, threw };
}

test("SessionStart: the broken box gives one critical toolsHealth part with the fix; no spawn", () => {
  const root = box();
  const parts = noSpawn(() =>
    toolsSessionParts(root, { source: "startup", now: NOW, launch: () => {} }),
  );
  const lines = parts.toolsHealth.split("\n");
  assert.equal(lines.length, 3, parts.toolsHealth);
  assert.ok(
    lines.includes(
      "[tools] unsafe: gopeak 2.3.8 is below the security floor 2.4.1, GHSA-v24g-v3px-jxv7; gopeak: install broken (missing @modelcontextprotocol/sdk) — run tool-currency.mjs install",
    ),
    parts.toolsHealth,
  );
  assert.ok(
    lines.some((l) =>
      /^\[tools\] context7: install broken \(missing @modelcontextprotocol\/node/.test(l),
    ),
  );
  assert.ok(lines.some((l) => /^\[tools\] figma-developer-mcp: install broken/.test(l)));
  assert.doesNotMatch(
    parts.tools ?? "",
    /gopeak/,
    "the unsafe floor line lives in toolsHealth only",
  );
});

test("SessionStart: a healthy tree adds no health line, and the snapshot carries no health field", () => {
  const root = healthy();
  const parts = noSpawn(() =>
    toolsSessionParts(root, { source: "startup", now: NOW, launch: () => {} }),
  );
  assert.equal(parts.toolsHealth, undefined);
  const snap = assessAll(root, { now: NOW, env: NO_PATH });
  assert.equal(snap.health, undefined);
  assert.ok(snap.items.every((i) => !("health" in i)));
  assert.doesNotMatch(statusText(snap), /broken|unsafe|unverifiable/);
});

test("status labels broken and unsafe with the reasons and the fix", () => {
  const out = [];
  main(["status"], { root: box(), now: NOW, print: (s) => out.push(s) });
  const text = out.join("\n");
  assert.match(
    text,
    /context7 .* broken {2}\[context7: install broken \(missing .*\); run: node \.playdreams\/scripts\/tool-currency\.mjs install\]/,
  );
  assert.match(text, /gopeak .* unsafe {2}\[gopeak 2\.3\.8 is below the security floor 2\.4\.1/);
});

test("dismiss and snooze refuse an unsafe item; a broken one is not dismissable either way", () => {
  const root = box();
  const out = [];
  const print = (s) => out.push(s);
  assert.equal(dismiss(root, "gopeak", { now: NOW }).refused, "unsafe");
  assert.equal(snooze(root, "gopeak", 3, { now: NOW }).refused, "unsafe");
  assert.equal(main(["dismiss", "gopeak"], { root, now: NOW, print }), 1);
  assert.equal(main(["snooze", "gopeak"], { root, now: NOW, print }), 1);
  assert.match(out.join("\n"), /gopeak is unsafe .*cannot be dismissed or snoozed — run: node/);
  // Still shown after the refused attempts.
  const parts = toolsSessionParts(root, { source: "startup", now: NOW, launch: () => {} });
  assert.match(parts.toolsHealth, /unsafe: gopeak 2\.3\.8/);
});

test("preflight: a broken tool is reported with the fix and the check is false; PATH is info", () => {
  const bad = mcpExternalDeps(box(), { env: NO_PATH });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.broken.map((b) => [b.pkg, b.status]).sort(), [
    ["@upstash/context7-mcp", "broken"],
    ["figma-developer-mcp", "broken"],
    ["gopeak", "unsafe"],
  ]);
  assert.match(bad.broken[0].fix, /tool-currency\.mjs install/);
  const good = mcpExternalDeps(healthy(), { env: NO_PATH });
  assert.deepEqual([good.ok, good.broken, good.unverifiable], [true, [], []]);
});

// ---- the launcher: every M1.2 fixture starts or refuses exactly as E2 says --------------------
test("launcher: nested and hoisted trees start silently", () => {
  for (const root of [
    project("surf-nested-", (r) => nestedTree(join(r, ".playdreams", "mcp-external"))),
    healthy(),
  ]) {
    const r = launchPkg(root, "gopeak:gopeak");
    assert.equal(r.threw, null);
    assert.equal(r.spawned.length, 1);
    assert.deepEqual(r.lines, []);
  }
});

test("launcher: broken starts with one stderr line; unsafe exits before any spawn", () => {
  const root = box();
  const c7 = launchPkg(root, "@upstash/context7-mcp:context7-mcp");
  assert.equal(c7.spawned.length, 1, "broken is a heuristic: the server still starts");
  assert.equal(c7.lines.length, 1);
  assert.match(
    c7.lines[0],
    /^\[mcp-env\] context7: install broken \(missing .*\) — starting anyway; run: node/,
  );
  const gp = launchPkg(root, "gopeak:gopeak");
  assert.equal(gp.spawned.length, 0, "unsafe: nothing spawned");
  assert.match(
    gp.threw,
    /gopeak 2\.3\.8 is below the security floor 2\.4\.1.*refusing to start it; run: node \.playdreams\/scripts\/tool-currency\.mjs install.*optional.*"editorBridge": "none"/,
  );
  assert.ok(!gp.threw.includes("\n"), "one line");
});

test("launcher: the legacy fallback is checked against its own tree", () => {
  const root = project("surf-legacy-", (r) => {
    const old = join(r, ".playdreams", "mcp-servers", "node_modules");
    pkgAt(join(old, "gopeak"), {
      name: "gopeak",
      version: "2.4.1",
      deps: ["@modelcontextprotocol/sdk"],
    });
    depAt(old, "ws");
  });
  const r = launchPkg(root, "gopeak:gopeak");
  assert.equal(r.spawned.length, 1);
  assert.match(r.lines[0], /FALLBACK to the old/);
  assert.match(
    r.lines[1],
    /install broken \(missing @modelcontextprotocol\/sdk\) — starting anyway/,
  );
  assert.equal(r.lines.length, 2);
});

test("launcher: a healthy global starts; an unsafe global gopeak is refused", () => {
  const mk = (version) => {
    const prefix = makeTempDir("surf-global-");
    pkgAt(join(prefix, "node_modules", "gopeak"), {
      name: "gopeak",
      version,
      deps: ["@modelcontextprotocol/sdk"],
    });
    depAt(join(prefix, "node_modules"), "@modelcontextprotocol/sdk");
    depAt(join(prefix, "node_modules"), "ws");
    return globalShimEnv(prefix, "gopeak", "node_modules/gopeak/cli.js");
  };
  const root = project("surf-global-proj-");
  const ok = launchPkg(root, "gopeak:gopeak", mk("2.4.1"));
  assert.equal(ok.spawned.length, 1);
  assert.deepEqual(ok.lines.length, 1, "only the existing 'using the global install' line");
  const bad = launchPkg(root, "gopeak:gopeak", mk("2.4.0"));
  assert.equal(bad.spawned.length, 0);
  assert.match(bad.threw, /gopeak 2\.4\.0 is below the security floor/);
});

test("launcher: a PATH gopeak (opaque command) starts with one info line", () => {
  const dir = makeTempDir("surf-path-");
  const f = join(dir, WIN ? "gopeak.cmd" : "gopeak");
  writeFileSync(f, WIN ? "@echo off\r\necho gopeak\r\n" : "#!/bin/sh\necho gopeak\n");
  if (!WIN) chmodSync(f, 0o755);
  const env = WIN ? { PATH: dir, PATHEXT: ".CMD" } : { PATH: dir };
  const r = launchPkg(project("surf-path-proj-"), "gopeak:gopeak", env);
  assert.equal(r.threw, null);
  assert.equal(r.spawned.length, 1);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /from PATH \(version unknown\)/);
});
