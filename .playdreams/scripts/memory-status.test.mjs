import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PRESERVED_FILE, sha256 } from "./lib/overflow-preserved.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { injectMemory } from "./memory-inject.mjs";
import { gameMemoryLine, memoryStatus, memoryWarnings, STATUS_LINE_MAX } from "./memory-status.mjs";
import { GAME_MEMORY, MEMORY_OVERFLOW_DIR, TELEMETRY_LOG } from "./paths.mjs";

function bigStore() {
  const dir = makeTempDir("pd-ms-store-");
  writeFileSync(join(dir, "MEMORY.md"), "- [a](a.md) — hook\n".repeat(1400)); // ~27 KB
  return dir;
}

test("a confirmed over-limit index adds one [auto-memory] line", () => {
  const root = makeTempDir("pd-ms-root-");
  const env = { PLAYDREAMS_AUTO_MEMORY_DIR: bigStore() };
  const s = memoryStatus(root, { env, homedir: root });
  assert.deepEqual(s.active, ["auto-memory"]);
  assert.equal(s.lines.length, 1);
  assert.match(s.lines[0], /^\[auto-memory\] confirmed .*NOT loaded/);
});

test("disable wins over a confirmed directory", () => {
  const root = makeTempDir("pd-ms-root-");
  const env = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", PLAYDREAMS_AUTO_MEMORY_DIR: bigStore() };
  assert.deepEqual(memoryWarnings(root, { env, homedir: root }), []);
});

test("record:true appends one memory-status event naming the active lines, numbers only", () => {
  const root = makeTempDir("pd-ms-rec-");
  const dir = bigStore();
  memoryWarnings(root, { env: { PLAYDREAMS_AUTO_MEMORY_DIR: dir }, homedir: root, record: true });
  const rows = readFileSync(join(root, TELEMETRY_LOG), "utf8").trim().split("\n");
  const ev = JSON.parse(rows.at(-1));
  assert.equal(ev.kind, "memory-status");
  assert.deepEqual(ev.active, ["auto-memory"]);
  assert.equal(ev.autoMemoryState, "confirmed");
  assert.ok(!rows.join("\n").includes(dir));
});

test("record:true with nothing active writes no event", () => {
  const root = makeTempDir("pd-ms-quiet-");
  memoryWarnings(root, { env: {}, homedir: root, record: true });
  assert.throws(() => readFileSync(join(root, TELEMETRY_LOG), "utf8"), /ENOENT/);
});
function withMemory(text) {
  const root = makeTempDir("pd-ms-mem-");
  writeFileSync(join(root, GAME_MEMORY), text);
  return root;
}
const facts = (n) =>
  Array.from({ length: n }, (_, i) => `- fact ${i} ${"x".repeat(90)}\n`).join("");

test("#13: under the injection budget is silent", () => {
  assert.equal(gameMemoryLine(withMemory(`# F\n\n${facts(10)}`)), null);
});

test("#13: between the injection and storage budgets names the units not injected", () => {
  const text = `# F\n\n${facts(30)}`;
  const line = gameMemoryLine(withMemory(text));
  const keptEntries = injectMemory(text, GAME_MEMORY)
    .split("\n")
    .filter((l) => l.startsWith("- ") || l.startsWith("# ")).length;
  assert.match(line, /^\[memory\] MEMORY\.md 3,\d{3} chars stored, 1,\d{3} injected — /);
  assert.match(line, new RegExp(`— ${31 - keptEntries} of 31 units not injected;`));
  assert.ok(!line.includes("--enforce"), "--enforce trims storage, not injection");
});

test("#13: over the storage budget is ONE line with the storage suffix and --enforce", () => {
  const root = withMemory(`# F\n\n${facts(70)}`);
  const lines = memoryWarnings(root, { env: {}, homedir: root }).filter((l) =>
    l.includes("MEMORY.md"),
  );
  assert.equal(lines.length, 1);
  assert.match(lines[0], /over the 6,000-char storage budget; trim it, or: node .*--enforce/);
});

test("#13: pinned units (headings) are counted like any other unit", () => {
  const text = `# A\n## B\n${facts(20)}`;
  assert.match(gameMemoryLine(withMemory(text)), / of 22 units not injected/);
});

test("#13: the worst-case line stays within STATUS_LINE_MAX", () => {
  const line = gameMemoryLine(withMemory(`# F\n\n${facts(2000)}`));
  assert.ok(line.length <= STATUS_LINE_MAX, `${line.length} chars`);
});
test("#11: only overflow NOT recorded as preserved counts toward the banner line", () => {
  const root = makeTempDir("pd-ms-ovf-");
  const dir = join(root, MEMORY_OVERFLOW_DIR);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "2026-09-10.md.overflow.md"), "safe");
  writeFileSync(
    join(dir, PRESERVED_FILE),
    JSON.stringify({ "2026-09-10.md.overflow.md": { sha256: sha256(Buffer.from("safe")) } }),
  );
  assert.deepEqual(memoryWarnings(root, { env: {}, homedir: root }), []);
  writeFileSync(join(dir, "2026-09-10.md.overflow.md"), "a new drop replaced it");
  assert.match(memoryWarnings(root, { env: {}, homedir: root })[0], /overflow: 1 file\(s\)/);
});
