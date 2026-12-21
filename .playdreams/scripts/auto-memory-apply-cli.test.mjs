// End to end on the shape seen in the field (25.9 KB / 112 entries): a synthetic, multi-byte index
// of 112 entries plus 3 duplicates, 25,429 bytes — over the 25,000-byte limit.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "./auto-memory.mjs";
import { BASE_RE, backupRoot, writeBackup } from "./lib/auto-memory-backup.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const backupDirs = (root) => readdirSync(root).filter((n) => BASE_RE.test(n));

function capture() {
  const out = [];
  return { out, io: { log: (s) => out.push(String(s)), error: (s) => out.push(String(s)) } };
}

function fieldIndex() {
  const lines = ["# Memory Index", ""];
  for (let i = 0; i < 112; i++)
    lines.push(`- [Entry ${i} — é日本](e${i}.md) — ${"hook text é ".repeat(14)}`);
  lines.push(lines[5], lines[6], lines[7]); // three byte-exact duplicates
  return `${lines.join("\n")}\n`;
}
function field(eol = "\n") {
  const root = makeTempDir("pd-am-e2e-");
  const dir = join(root, "mem");
  mkdirSync(dir);
  writeFileSync(join(dir, "MEMORY.md"), fieldIndex().replace(/\n/g, eol));
  for (let i = 0; i < 112; i++) writeFileSync(join(dir, `e${i}.md`), `topic ${i}`);
  return { root, dir, env: { PLAYDREAMS_AUTO_MEMORY_DIR: dir } };
}
const run = (s, argv) => {
  const { out, io } = capture();
  const code = main(argv, { root: s.root, homedir: s.root, env: s.env, io });
  return { code, text: out.join("\n") };
};
const baseFrom = (text) => /--base ([0-9a-f]{16})/.exec(text)[1];
const pick = Array.from({ length: 40 }, (_, i) => `e${i}.md`).join(",");

for (const eol of ["\n", "\r\n"]) {
  test(`field shape (${JSON.stringify(eol)}): audit → apply → audit, then apply is a no-op`, () => {
    const s = field(eol);
    const a1 = run(s, ["--audit", "--archive", pick]);
    assert.match(a1.text, /index: 2\d,\d{3} bytes \/ 25,000/);
    const ap = run(s, ["--apply", "--base", baseFrom(a1.text), "--archive", pick]);
    assert.equal(ap.code, 0, ap.text);
    assert.match(ap.text, /no active Claude Code session/);
    assert.match(ap.text, /below warnAt/);
    const a2 = run(s, ["--audit", "--archive", pick]);
    assert.match(a2.text, /plan: nothing to do/);
    const again = run(s, ["--apply", "--base", baseFrom(a2.text), "--archive", pick]);
    assert.equal(again.code, 0);
    assert.match(again.text, /nothing to apply/);
    assert.equal(backupDirs(join(s.dir, ".harness-backups")).length, 1, "a no-op adds no backup");
    if (eol === "\r\n")
      assert.ok(
        !readFileSync(join(s.dir, "MEMORY.md"), "utf8").replace(/\r\n/g, "").includes("\n"),
      );
  });
}

test("apply refuses a candidate directory and exits 1", () => {
  const s = field();
  const env = {};
  mkdirSync(join(s.root, ".claude"), { recursive: true });
  writeFileSync(
    join(s.root, ".claude", "settings.json"),
    JSON.stringify({ autoMemoryDirectory: s.dir }),
  );
  const a = run({ ...s, env }, ["--audit"]);
  const ap = run({ ...s, env }, ["--apply", "--base", baseFrom(a.text)]);
  assert.equal(ap.code, 1);
  assert.match(ap.text, /only a confirmed directory/);
});

test("apply without --base is refused", () => {
  const ap = run(field(), ["--apply"]);
  assert.equal(ap.code, 1);
  assert.match(ap.text, /--base <digest> from --audit is required/);
});

function sevenBackups(dir) {
  const root = backupRoot(dir);
  for (let i = 0; i < 7; i++) {
    const now = () => new Date(`2026-09-2${i}T00:00:00Z`);
    writeBackup({ dir, root, base: String(i).padStart(16, "0"), files: ["MEMORY.md"], now });
  }
  return root;
}

// Every file under dir with its size — the "no filesystem change" snapshot.
function tree(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(`${p}:${statSync(p).size}`);
    }
  };
  walk(dir);
  return out.sort();
}

test("--prune-backups keeps the newest 5", () => {
  const s = field();
  const root = sevenBackups(s.dir);
  const r = run(s, ["--prune-backups"]);
  assert.equal(r.code, 0);
  assert.match(r.text, /removed 2 backup/);
  assert.equal(backupDirs(root).length, 5);
});

test("--prune-backups refuses a --backup-dir that is not a harness backup root", () => {
  const s = field();
  const general = makeTempDir("pd-am-general-");
  for (let i = 0; i < 7; i++) {
    mkdirSync(join(general, `project-${i}`));
    writeFileSync(join(general, `project-${i}`, "manifest.json"), '{"files":[]}');
  }
  const before = tree(general);
  const r = run(s, ["--prune-backups", "--backup-dir", general]);
  assert.equal(r.code, 1);
  assert.match(r.text, /FAIL.*not a harness backup root/);
  assert.deepEqual(tree(general), before, "nothing deleted");
});

test("--prune-backups reports a partial prune per folder with a fail verdict", () => {
  const s = field();
  const root = sevenBackups(s.dir);
  const oldest = String(0).padStart(16, "0");
  writeFileSync(join(root, oldest, "operator-note.txt"), "keep me"); // rmdir cannot remove it
  const r = run(s, ["--prune-backups"]);
  assert.equal(r.code, 1);
  assert.match(r.text, new RegExp(`not removed ${oldest}`));
  assert.match(r.text, /removed 1 backup/);
  assert.match(r.text, /FAIL/);
  assert.ok(!r.text.includes("    at "), "no stack trace");
  assert.equal(readFileSync(join(root, oldest, "operator-note.txt"), "utf8"), "keep me");
});

test("--prune-backups refuses every state but confirmed and changes nothing", () => {
  const s = field();
  const backups = sevenBackups(s.dir);
  const before = tree(s.dir);
  const cfg = makeTempDir("pd-am-cfg-");
  mkdirSync(join(cfg, "projects", "p"), { recursive: true });
  const settingsRoot = makeTempDir("pd-am-set-");
  mkdirSync(join(settingsRoot, ".claude"));
  writeFileSync(
    join(settingsRoot, ".claude", "settings.json"),
    JSON.stringify({ autoMemoryDirectory: s.dir }),
  );
  const derived = join(cfg, "projects", "p", "memory");
  const cases = {
    "candidate (settings)": { root: settingsRoot, env: {} },
    "candidate (derived)": {
      root: s.root,
      env: { CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_PROJECT_DIR_NAME: "p" },
    },
    unverifiable: { root: s.root, env: { PLAYDREAMS_AUTO_MEMORY_DIR: join(s.root, "nope") } },
    disabled: {
      root: s.root,
      env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", PLAYDREAMS_AUTO_MEMORY_DIR: s.dir },
    },
  };
  mkdirSync(derived);
  for (const [state, c] of Object.entries(cases)) {
    const { out, io } = capture();
    const code = main(["--prune-backups", "--backup-dir", backups], {
      root: c.root,
      homedir: c.root,
      env: c.env,
      io,
    });
    assert.equal(code, 1, state);
    assert.match(out.join("\n"), /only a confirmed directory/, state);
    assert.deepEqual(tree(s.dir), before, `${state}: nothing changed`);
  }
});
