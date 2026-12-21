import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "./auto-memory.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function capture() {
  const out = [];
  return { out, io: { log: (s) => out.push(String(s)), error: (s) => out.push(String(s)) } };
}

test("--where prints the state and the full path, terminal only", () => {
  const root = makeTempDir("pd-amcli-");
  const dir = join(root, "mem");
  mkdirSync(dir);
  const { out, io } = capture();
  const code = main(["--where"], {
    root,
    homedir: root,
    env: { PLAYDREAMS_AUTO_MEMORY_DIR: dir },
    io,
  });
  assert.equal(code, 0);
  assert.ok(out.includes("[auto-memory] state: confirmed"));
  assert.ok(out.includes(`[auto-memory] directory: ${dir}`));
});

test("--where on an unresolved store is unverifiable and says how to confirm", () => {
  const root = makeTempDir("pd-amcli-none-");
  const { out, io } = capture();
  const code = main(["--where"], { root, homedir: root, env: {}, io });
  assert.equal(code, 2);
  assert.ok(out.some((l) => l.includes("PLAYDREAMS_AUTO_MEMORY_DIR")));
});
function confirmedStore(index, extra = {}) {
  const root = makeTempDir("pd-amcli-a-");
  const dir = join(root, "mem");
  mkdirSync(dir);
  writeFileSync(join(dir, "MEMORY.md"), index);
  for (const [n, s] of Object.entries(extra)) writeFileSync(join(dir, n), s);
  return { root, dir, env: { PLAYDREAMS_AUTO_MEMORY_DIR: dir } };
}

test("--audit prints sizes, coverage, checks, every line, the plan and the base", () => {
  const s = confirmedStore("# I\n\n- [A](a.md) — x\n- [A](a.md) — x\n- [B](b.md) — y\n", {
    "a.md": "a",
    "b.md": "b",
  });
  const { out, io } = capture();
  const code = main(["--audit", "--archive", "b.md"], {
    root: s.root,
    homedir: s.root,
    env: s.env,
    io,
  });
  assert.equal(code, 0);
  const text = out.join("\n");
  assert.match(text, /\[auto-memory\] state: confirmed/);
  assert.match(text, /index: \d+ bytes \/ 25,000/);
  assert.match(text, /parse coverage: 100\.0%/);
  assert.match(text, /L4 +\d+B parsed +a\.md +\[exact-duplicate\]/);
  assert.match(
    text,
    /plan: remove 1 duplicate line, move 1 line to archive\.md, add the pointer line/,
  );
  assert.match(text, /--apply --base [0-9a-f]{16} --archive b\.md/);
  assert.ok(!text.includes(s.dir), "audit never prints the directory path");
});

test("audit of an empty index is unverifiable", () => {
  const s = confirmedStore("");
  const { io } = capture();
  assert.equal(main(["--audit"], { root: s.root, homedir: s.root, env: s.env, io }), 2);
});

test("--audit runs on a candidate directory too (read-only)", () => {
  const root = makeTempDir("pd-amcli-cand-");
  const dir = join(root, "am");
  mkdirSync(dir);
  writeFileSync(join(dir, "MEMORY.md"), "- [A](a.md) — x\n");
  mkdirSync(join(root, ".claude"), { recursive: true });
  writeFileSync(
    join(root, ".claude", "settings.json"),
    JSON.stringify({ autoMemoryDirectory: dir }),
  );
  const { out, io } = capture();
  assert.equal(main(["--audit"], { root, homedir: root, env: {}, io }), 0);
  assert.ok(out.includes("[auto-memory] state: candidate (settings)"));
});
