// A14: pretool-dispatch loads only the gate group a tool call needs. A Read/Grep pays for the five
// always-on gates, never for the Write, shell, MCP or dispatch gates (whose imports used to cost
// every tool call ~0.6 s on Windows). Decisions are unchanged: pretool-dispatch.test.mjs and
// pretool-dispatch-compose.test.mjs run the same gates through the same code.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import Module from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { groupFor } from "./pretool-dispatch.mjs";

const HOOKS_DIR = dirname(fileURLToPath(import.meta.url));
const DISPATCHER = join(HOOKS_DIR, "pretool-dispatch.mjs");

test("groupFor routes each tool to exactly the gate group checksFor needs", () => {
  assert.equal(groupFor("Read"), null);
  assert.equal(groupFor("Grep"), null);
  assert.equal(groupFor("Write"), "write");
  assert.equal(groupFor("Edit"), "write");
  assert.equal(groupFor("Bash"), "shell");
  assert.equal(groupFor("PowerShell"), "shell");
  assert.equal(groupFor("NotebookEdit"), "shell");
  assert.equal(groupFor("mcp__pd-godot-engineering__create_scene"), "mcp");
  assert.equal(groupFor("mcp__unity__assets-refresh"), "mcp");
  assert.equal(groupFor("Task"), "dispatch");
  assert.equal(groupFor("Agent"), "dispatch");
  assert.equal(groupFor("SendMessage"), "message");
  assert.equal(groupFor("Skill"), "skill");
  assert.equal(groupFor(undefined), null);
});

test("every group module the dispatcher can load exists", () => {
  const src = readFileSync(DISPATCHER, "utf8");
  const mods = [...src.matchAll(/import\("\.\/([\w-]+\.mjs)"\)/g)].map((m) => m[1]);
  assert.ok(mods.length >= 5, `group modules found: ${mods.join(", ")}`);
  for (const m of mods) assert.doesNotThrow(() => readFileSync(join(HOOKS_DIR, m)), m);
});

// Cold start: the dispatcher handling a Read vs a child that loads every gate (importing the module
// as a library loads all groups). Relative, so a slow box moves both sides. The samples are PAIRED
// (one lazy, one full, back to back) and the verdict is the MEDIAN of the per-pair ratios: a burst of
// load from a concurrent suite corrupts a pair or two, never the median. A min-of-3 per side, run
// one side after the other, let one side catch a quiet second and the other a busy one.
function spawnMs(args, input, cwd) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, args, { windowsHide: true, cwd, input, encoding: "utf8" });
  const ms = performance.now() - t0;
  assert.equal(r.status, 0, r.stderr);
  return ms;
}
function pairedRatio(a, b, cwd, rounds = 9) {
  const pairs = [];
  for (let i = 0; i < rounds; i++)
    pairs.push([spawnMs(a.args, a.input, cwd), spawnMs(b.args, b.input, cwd)]);
  const ratios = pairs.map(([x, y]) => x / y).sort((p, q) => p - q);
  return { ratio: ratios[Math.floor(rounds / 2)], pairs };
}

test("cold start: a Read call costs well under a full gate load", () => {
  const tmp = makeTempDir("pretool-lazy-");
  try {
    const read = JSON.stringify({ tool_name: "Read", tool_input: { file_path: "a.txt" } });
    const lazySide = { args: [DISPATCHER], input: read };
    const fullSide = {
      args: [
        "--input-type=module",
        "-e",
        `await import(${JSON.stringify(pathToFileURL(DISPATCHER).href)})`,
      ],
      input: "",
    };
    // A load burst can outlast a whole sample: a miss is measured once more before it fails. The
    // mechanism itself is pinned clock-free by the import-trace test below.
    let { ratio, pairs } = pairedRatio(lazySide, fullSide, tmp);
    if (ratio >= 0.8) ({ ratio, pairs } = pairedRatio(lazySide, fullSide, tmp));
    const shown = pairs.map(([x, y]) => `${x.toFixed(0)}/${y.toFixed(0)}`).join(" ");
    console.log(
      `[A14] Read dispatch / full gate load, median ratio ${ratio.toFixed(2)}: ${shown} ms`,
    );
    assert.ok(ratio < 0.8, `median Read/full ratio ${ratio.toFixed(2)} (pairs ${shown} ms)`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// The mechanism behind the timing above, decided without a clock: the modules a Read dispatch
// actually resolves. A Read loads NO group module; a Write loads the write group (positive control,
// so an import trace that saw nothing cannot pass).
function resolvedBy(input, cwd) {
  const hook = [
    'import { registerHooks } from "node:module";',
    'import { writeSync } from "node:fs";',
    "const seen = [];",
    "registerHooks({ resolve(s, c, next) { const r = next(s, c); seen.push(r.url); return r; } });",
    'process.on("exit", () => writeSync(2, ["", "@@RESOLVED@@" + JSON.stringify(seen), ""].join("\\n")));',
  ].join("\n");
  const r = spawnSync(
    process.execPath,
    ["--import", `data:text/javascript,${encodeURIComponent(hook)}`, DISPATCHER],
    { windowsHide: true, cwd, input, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  const m = /@@RESOLVED@@(.*)/.exec(r.stderr);
  assert.ok(m, `no import trace: ${r.stderr}`);
  return JSON.parse(m[1]).map((u) => u.split("/").pop());
}

test("a Read dispatch resolves no gate-group module; a Write resolves the write group", (t) => {
  if (typeof Module.registerHooks !== "function")
    return t.skip("node without module.registerHooks");
  const groups = [...readFileSync(DISPATCHER, "utf8").matchAll(/import\("\.\/([\w-]+\.mjs)"\)/g)]
    .map((m) => m[1])
    .filter((f) => f !== "hook-io.mjs");
  const tmp = makeTempDir("pretool-lazy-trace-");
  try {
    const read = resolvedBy(
      JSON.stringify({ tool_name: "Read", tool_input: { file_path: "a.txt" } }),
      tmp,
    );
    assert.deepEqual(
      groups.filter((g) => read.includes(g)),
      [],
      `a Read loaded: ${read.join(", ")}`,
    );
    const write = resolvedBy(
      JSON.stringify({ tool_name: "Write", tool_input: { file_path: "a.txt", content: "x" } }),
      tmp,
    );
    assert.ok(write.includes("pretool-write-checks.mjs"), `a Write loaded: ${write.join(", ")}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
