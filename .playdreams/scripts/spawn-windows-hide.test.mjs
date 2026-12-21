// @policy-test
// Every child process the harness starts is HIDDEN on Windows. A child started without
// `windowsHide: true` from a console-less parent (a test runner's worker, a hook, a detached
// launcher) gets its own visible console window: `test-run.mjs --full` once popped about a dozen
// empty windows on the owner's box. Decidable, so it is a test (doctrine #8).
//
// Two halves. (1) lib/env-child.mjs, the one spawn surface under .playdreams (env-spawn-guard),
// defaults `windowsHide: true` for every wrapper call. (2) Every module that imports
// node:child_process directly (env-child itself, tests, harness-dev tooling) names `windowsHide`
// in the arguments of each call. Nowhere may a call turn it off.
//
// Held out of the manifest for cause: it scans the dev-only harness-dev/ tree.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";

const ROOT = repoRoot(import.meta.url);
const ROOTS = [".playdreams/scripts", ".playdreams/hooks", "harness-dev/scripts"];
const SKIP_DIRS = new Set(["node_modules", "dist", "var", "templates", "code-templates"]);
const ENV_CHILD = ".playdreams/scripts/lib/env-child.mjs";
// path -> why its direct node:child_process calls may omit `windowsHide` at the call site.
const ALLOW = new Map([
  [
    ENV_CHILD,
    "every cp.* call goes through withEnv(), which defaults windowsHide (asserted below)",
  ],
]);
const FNS = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
const CP = `["'](?:node:)?child_process["']`;
const NAMED = new RegExp(String.raw`import\s*\{([^}]*)\}\s*from\s*${CP}`, "g");
const NS = [
  new RegExp(String.raw`import\s*\*\s*as\s+(\w+)\s+from\s*${CP}`, "g"),
  new RegExp(
    String.raw`(?:const|let|var)\s+(\w+)\s*=\s*(?:await\s+import|require)\s*\(\s*${CP}`,
    "g",
  ),
];
const DESTRUCT = new RegExp(
  String.raw`(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:await\s+import|require)\s*\(\s*${CP}`,
  "g",
);

function bindings(src) {
  const names = new Map(); // local name -> child_process fn
  const spaces = new Set();
  const addList = (list, sep) => {
    for (const part of list.split(",")) {
      const [orig, local] = part
        .trim()
        .split(sep)
        .map((s) => s.trim());
      if (FNS.includes(orig)) names.set(local || orig, orig);
    }
  };
  for (const m of src.matchAll(NAMED)) addList(m[1], /\s+as\s+/);
  for (const m of src.matchAll(DESTRUCT)) addList(m[1], /\s*:\s*/);
  for (const re of NS) for (const m of src.matchAll(re)) spaces.add(m[1]);
  return { names, spaces };
}

// The text between the call's parentheses, skipping strings, templates and comments.
function argText(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++;
    } else if (c === "/" && src[i + 1] === "/") i = src.indexOf("\n", i);
    else if (c === "/" && src[i + 1] === "*") i = src.indexOf("*/", i) + 1;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return src.slice(open + 1, i);
    if (i < 0) break;
  }
  return src.slice(open + 1);
}

/** Direct node:child_process calls in `src` whose arguments never name `windowsHide`. */
export function unhiddenCalls(src) {
  const { names, spaces } = bindings(src);
  const out = [];
  const callees = [...names.keys()].map((n) => String.raw`(?<![.\w$])${n}`);
  for (const s of spaces) callees.push(String.raw`\b${s}\.(?:${FNS.join("|")})`);
  if (!callees.length) return out;
  const re = new RegExp(String.raw`(?:${callees.join("|")})\s*\(`, "g");
  for (const m of src.matchAll(re)) {
    const open = m.index + m[0].length - 1;
    if (/\bwindowsHide\b/.test(argText(src, open))) continue;
    out.push({ line: src.slice(0, m.index).split("\n").length, call: m[0].replace(/\s*\($/, "") });
  }
  return out;
}

function modules() {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(join(dir, e.name), r);
      else if (/\.(mjs|cjs|js)$/.test(e.name))
        out.push({ path: r, src: readFileSync(join(dir, e.name), "utf8") });
    }
  };
  for (const r of ROOTS) if (existsSync(join(ROOT, r))) walk(join(ROOT, r), r);
  return out;
}
const all = modules();
const THIS = ".playdreams/scripts/spawn-windows-hide.test.mjs";

test("the rule fires on a call without windowsHide and passes one that names it", () => {
  const fixture = [
    'import { spawn, execFileSync as efs } from "node:child_process";',
    'import * as cp from "child_process";',
    'const { fork } = await import("node:child_process");',
    'spawn("git", ["status"], { cwd: "." });',
    'efs("node", ["-v"]);',
    'cp.spawnSync("npm", ["test"], { stdio: "inherit" });',
    'fork("./x.mjs");',
    'spawn("git", [], { windowsHide: true, cwd: f(")") });',
    "/x/.exec(s); obj.spawn(1);",
  ].join("\n");
  assert.deepEqual(
    unhiddenCalls(fixture).map((c) => `${c.line}:${c.call}`),
    ["4:spawn", "5:efs", "6:cp.spawnSync", "7:fork"],
  );
  assert.deepEqual(unhiddenCalls('import { spawn } from "./lib/env-child.mjs"; spawn("x");'), []);
});

test("discovery is non-vacuous: many modules call node:child_process directly", () => {
  const callers = all.filter((m) => {
    const b = bindings(m.src);
    return b.names.size || b.spaces.size;
  });
  assert.ok(callers.length >= 100, `only ${callers.length} direct child_process modules found`);
});

test("lib/env-child.mjs defaults windowsHide: true for every wrapper call", () => {
  const src = readFileSync(join(ROOT, ENV_CHILD), "utf8");
  const body = src.slice(
    src.indexOf("function withEnv("),
    src.indexOf("\n}\n", src.indexOf("function withEnv(")),
  );
  const returns = [...body.matchAll(/return\s+([^;]+);/g)].map((m) => m[1]);
  assert.equal(returns.length, 2, "withEnv's two returns (harnessChild + scrubbed)");
  for (const r of returns) assert.match(r, /windowsHide:\s*true/, `withEnv returns ${r}`);
});

test("GUARD: every direct node:child_process call names windowsHide", () => {
  const bad = [];
  for (const m of all) {
    if (ALLOW.has(m.path) || m.path === THIS) continue;
    for (const c of unhiddenCalls(m.src)) bad.push(`${m.path}:${c.line} ${c.call}`);
  }
  assert.deepEqual(
    bad,
    [],
    "add `windowsHide: true` to each call's options (a new options object if it has none)",
  );
});

test("GUARD: no call turns windowsHide off", () => {
  const bad = all
    .filter((m) => m.path !== THIS && /\bwindowsHide\s*:\s*false\b/.test(m.src))
    .map((m) => m.path);
  assert.deepEqual(bad, []);
});
