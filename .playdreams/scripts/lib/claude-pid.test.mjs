// claude-pid: env wins, the server's parent, the ancestry walk over an injected table, and the
// three platform table parsers (run on every OS through injection).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  asPid,
  claudePidOf,
  isClaude,
  MAX_HOPS,
  parseCim,
  parseProcStat,
  parsePs,
  processTable,
  walkToClaude,
} from "./claude-pid.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const table = (rows) => (pid) => rows[pid];
const ROWS = {
  10: { ppid: 1, name: "claude.exe", args: "claude.exe" },
  20: { ppid: 10, name: "bash.exe", args: "bash -c node hook.mjs" },
  30: { ppid: 20, name: "cmd.exe", args: "cmd /c node hook.mjs" },
  40: { ppid: 30, name: "node.exe", args: "node hook.mjs" },
  50: { ppid: 1, name: "claude", args: "claude" }, // another Claude Code
};

test("env CLAUDE_PID wins; garbage is ignored", () => {
  assert.equal(claudePidOf({ env: { CLAUDE_PID: "4321" }, table: () => assert.fail() }), 4321);
  for (const v of ["", "0", "-3", "12x", "1e3"]) assert.equal(asPid(v), null, v);
  assert.equal(claudePidOf({ env: { CLAUDE_PID: "x" }, ppid: 77, server: true }), 77);
});

test("the walk finds Claude through shells, the ancestor and not another Claude", () => {
  assert.equal(walkToClaude(table(ROWS), 30), 10, "two shells in between");
  assert.equal(walkToClaude(table(ROWS), 20), 10, "one shell");
  assert.equal(claudePidOf({ env: {}, ppid: 30, table: () => table(ROWS) }), 10);
});

test("a missing ancestor or too many hops is null", () => {
  assert.equal(walkToClaude(table({ 5: { ppid: 6, name: "sh" } }), 5), null);
  const deep = {};
  for (let i = 1; i <= MAX_HOPS + 1; i++) deep[i] = { ppid: i + 1, name: "sh", args: "sh" };
  deep[MAX_HOPS + 2] = { ppid: 1, name: "claude", args: "claude" };
  assert.equal(walkToClaude(table(deep), 1), null);
  assert.equal(walkToClaude(table(deep), 3), MAX_HOPS + 2, "within 8 hops");
});

test("node running Claude Code's cli counts; other node does not", () => {
  assert.ok(
    isClaude({
      name: "node",
      args: String.raw`node C:\npm\node_modules\@anthropic-ai\claude-code\cli.js`,
    }),
  );
  assert.ok(
    isClaude({ name: "/usr/bin/node", args: "/usr/bin/node /usr/local/bin/claude --resume" }),
  );
  assert.ok(!isClaude({ name: "node", args: "node .playdreams/hooks/studio-rewake.mjs" }));
  assert.ok(!isClaude({ name: "claude-helper", args: "claude-helper" }));
});

test("the walk result is cached per hook parent and re-walked when its pid died", () => {
  const dir = makeTempDir("claude-pid-");
  let walks = 0;
  const t = () => {
    walks++;
    return table(ROWS);
  };
  assert.equal(claudePidOf({ env: {}, ppid: 30, cacheDir: dir, table: t }), 10);
  assert.equal(claudePidOf({ env: {}, ppid: 30, cacheDir: dir, table: t }), 10);
  assert.equal(walks, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "ppid-30.json"), "utf8")), { claudePid: 10 });
  claudePidOf({ env: {}, ppid: 30, cacheDir: dir, table: t, isAlive: () => false });
  assert.equal(walks, 2);
});

test("the macOS, Windows and Linux table parsers", () => {
  const ps = parsePs(
    "  10     1 /Applications/claude --x\n  20    10 /bin/zsh -c node h.mjs\nbad\n",
  );
  assert.deepEqual(ps.get(10), {
    ppid: 1,
    name: "/Applications/claude",
    args: "/Applications/claude --x",
  });
  assert.equal(ps.get(20).ppid, 10);
  const cim = parseCim(
    '10\t1\tclaude.exe\t"C:/x/claude.exe"\r\n20\t10\tbash.exe\tbash -c a\tb\r\n\r\n',
  );
  assert.equal(cim.get(10).name, "claude.exe");
  assert.equal(cim.get(20).args, "bash -c a\tb");
  const st = parseProcStat("40 (node (x)) S 30 40 40 0", "node\0hook.mjs\0");
  assert.deepEqual(st, { ppid: 30, name: "node", args: "node hook.mjs" });
  assert.equal(parseProcStat("garbage"), null);
  const fs = {
    readFileSync: (p) => {
      if (p === "/proc/40/stat") return "40 (node) S 10 1 1";
      if (p === "/proc/10/stat") return "10 (claude) S 1 1 1";
      throw new Error("ENOENT");
    },
  };
  const linux = processTable({
    platform: "linux",
    fs,
    exec: () => assert.fail("no spawn on Linux"),
  });
  assert.equal(walkToClaude(linux, 40), 10);
  const win = processTable({
    platform: "win32",
    exec: (f) => {
      assert.equal(f, "powershell.exe");
      return "10\t1\tclaude.exe\t";
    },
  });
  assert.equal(win(10).name, "claude.exe");
  const mac = processTable({
    platform: "darwin",
    exec: (f) => {
      assert.equal(f, "ps");
      return "10 1 claude";
    },
  });
  assert.equal(mac(10).ppid, 1);
  const broken = processTable({
    platform: "darwin",
    exec: () => {
      throw new Error("no ps");
    },
  });
  assert.equal(broken(10), undefined);
});
