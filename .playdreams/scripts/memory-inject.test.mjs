// The SessionStart injection projection: small per-source projections under a hard total ceiling,
// with the on-disk storage untouched (proven in the storage-non-regression test at the bottom).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { AUTO_MARK, writeDaily } from "./memory-daily.mjs";
import {
  capForInjection,
  capTotalInjection,
  DAILY_PINNED_INJECT_TODAY,
  GAME_MEMORY_HEADER,
  HANDOFF_PREFIX,
  MEMORY_INJECT_BUDGET,
  projectDailyForInjection,
  projectNotesForInjection,
  SESSION_NOTES_HEADER,
  SESSIONSTART_INJECTION_CEILING,
  sessionLogHeader,
} from "./memory-inject.mjs";
import { boundedWrite } from "./memory-write.mjs";
import { datedMemory } from "./paths.mjs";

const FILE = ".playdreams/var/memory/2026-09-19.md";
const dailyWith = (pinned, auto = "- did a thing\n- did another") =>
  `${pinned}\n\n${AUTO_MARK}\n\n${auto}`;

test("marker present: pinned above AUTO_MARK, no auto bullets", () => {
  const out = projectDailyForInjection(dailyWith("# Handoff\n\n- decided X"), {
    pinnedBudget: 2500,
    filePath: FILE,
  });
  assert.match(out, /decided X/);
  assert.ok(!out.includes("did a thing"), "auto-region bullets are dropped");
});

test("marker absent: whole content is pinned, up to budget", () => {
  const out = projectDailyForInjection("# Just manual notes\n\n- a\n- b", {
    pinnedBudget: 2500,
    filePath: FILE,
  });
  assert.match(out, /Just manual notes/);
  assert.match(out, /- a\n- b/);
});

test("the pointer is the last line", () => {
  const out = projectDailyForInjection(dailyWith("# H\n\n- keep me", "- auto"), {
    pinnedBudget: 2500,
    filePath: FILE,
  });
  assert.match(out, /keep me/);
  assert.ok(out.trim().split("\n").at(-1).startsWith(HANDOFF_PREFIX));
});

test("duplicate/misordered markers: first AUTO_MARK wins for the pinned boundary", () => {
  const content = `# real handoff\n\n${AUTO_MARK}\n\nauto one\n\n${AUTO_MARK}\n\nauto two`;
  const out = projectDailyForInjection(content, {
    pinnedBudget: 2500,
    filePath: FILE,
  });
  assert.match(out, /real handoff/);
  assert.ok(!out.includes("auto one"));
  assert.ok(!out.includes("auto two"));
});

test("marker-like text inside prose (not line-leading) does not trigger a boundary", () => {
  const prose = `# H\n\nWe discussed the ${AUTO_MARK} marker mid-sentence here.\n\nstill pinned`;
  const out = projectDailyForInjection(prose, {
    pinnedBudget: 2500,
    filePath: FILE,
  });
  assert.match(out, /mid-sentence here/);
  assert.match(out, /still pinned/);
});

test("over budget: boundary-safe truncation, notice present, no mid-line/mid-identifier cut", () => {
  const long = Array.from({ length: 60 }, (_, i) => `- fact_${i}_identifier_kept_whole`).join("\n");
  const out = projectDailyForInjection(dailyWith(`# H\n\n${long}`), {
    pinnedBudget: 400,
    filePath: FILE,
  });
  assert.match(out, /\[truncated — full handoff in .*2026-09-19\.md\]/);
  // every surviving fact line is whole (no `- fact_` line ends mid-identifier)
  for (const line of out.split("\n")) {
    if (line.startsWith("- fact_")) assert.match(line, /^- fact_\d+_identifier_kept_whole$/);
  }
});

test("pointer ALWAYS present, naming the file", () => {
  for (const out of [
    projectDailyForInjection(dailyWith("# H\n\n- x"), {
      pinnedBudget: 2500,
      filePath: FILE,
    }),
    projectNotesForInjection("## Status\n\nworking", { budget: 800, filePath: "notes.md" }),
    projectDailyForInjection("", { pinnedBudget: 2500, filePath: FILE }),
  ]) {
    assert.ok(out.includes(HANDOFF_PREFIX), "handoff line present");
  }
  const daily = projectDailyForInjection(dailyWith("# H\n\n- x"), {
    pinnedBudget: 2500,
    filePath: FILE,
  });
  assert.ok(daily.includes(FILE), "names the on-disk file");
});

test("notes: all-pinned path, boundary-safe truncate + pointer", () => {
  const long = Array.from({ length: 40 }, (_, i) => `- note ${i} ${"y".repeat(40)}`).join("\n");
  const out = projectNotesForInjection(long, { budget: 300, filePath: "notes.md" });
  assert.ok(out.length < long.length, "projection smaller than the source");
  assert.ok(out.length <= 300 + 160, "pinned within budget plus the one-line pointer");
  assert.match(out, /\[truncated — full handoff in notes\.md\]/);
  assert.ok(out.includes(HANDOFF_PREFIX));
});

test("projection is strictly smaller than the whole file for a ~6000-char fixture", () => {
  const pinned = `# Handoff\n\n${Array.from({ length: 40 }, (_, i) => `- decision ${i}`).join("\n")}`;
  const auto = Array.from({ length: 120 }, (_, i) => `- auto bullet ${i} ${"z".repeat(20)}`).join(
    "\n",
  );
  const content = dailyWith(pinned, auto);
  assert.ok(content.length >= 3000, "fixture is a realistic size");
  const out = projectDailyForInjection(content, {
    pinnedBudget: DAILY_PINNED_INJECT_TODAY,
    filePath: FILE,
  });
  assert.ok(out.length < content.length, `projection ${out.length} < whole ${content.length}`);
});

test("capForInjection: caps MEMORY.md at budget, whole if within", () => {
  assert.equal(capForInjection("# facts\n- a", MEMORY_INJECT_BUDGET), "# facts\n- a");
  const big = Array.from({ length: 200 }, (_, i) => `- fact ${i} ${"q".repeat(20)}`).join("\n");
  const out = capForInjection(big, 300);
  assert.ok(out.length <= 300 + 80);
  assert.match(out, /\[truncated — full handoff in MEMORY\.md\]/);
});

// ── capTotalInjection ────────────────────────────────────────────────────────

function synthSection(header, body) {
  return `${header}\n${body}\n`;
}

test("capTotalInjection: under ceiling returns the input unchanged", () => {
  const banner = "=== SCOPE STATE (gate ledger) ===\nstage: intake";
  assert.equal(capTotalInjection(banner, 9000), banner);
});

test("capTotalInjection: drops lowest-priority first, keeps MEMORY.md + today pinned, ≤ ceiling", () => {
  const big = (n) => Array.from({ length: n }, (_, i) => `line ${i} ${"w".repeat(40)}`).join("\n");
  const body = (day) => `${day}-PINNED\n${big(25)}\n\n${HANDOFF_PREFIX} full log: ${day}.md`;
  const banner = [
    synthSection(GAME_MEMORY_HEADER, "MEMORY-FACTS keep me"),
    synthSection(SESSION_NOTES_HEADER, `NOTES ${big(15)}`),
    synthSection(sessionLogHeader("2026-09-19"), body("TODAY")),
    synthSection(sessionLogHeader("2026-09-18"), body("YESTERDAY")),
  ].join("\n");
  assert.ok(banner.length > 3000);

  const capped = capTotalInjection(banner, 3000);
  assert.ok(capped.length <= 3000, `capped ${capped.length} ≤ 3000`);
  assert.ok(capped.includes("MEMORY-FACTS"), "MEMORY.md is highest priority, kept");
  assert.ok(capped.includes("TODAY-PINNED"), "today pinned kept");
  assert.ok(!capped.includes("YESTERDAY-PINNED"), "yesterday dropped first");
});

test("capTotalInjection: hard-truncate guarantees ≤ ceiling even with one giant section", () => {
  const banner = synthSection(GAME_MEMORY_HEADER, "x".repeat(20000));
  const capped = capTotalInjection(banner, 5000);
  assert.ok(capped.length <= 5000, `capped ${capped.length} ≤ 5000`);
});

// ── storage non-regression: this module never touches the on-disk write ──────

test("storage is byte-identical: projecting does not change what writeDaily wrote", () => {
  const root = makeTempDir("pd-inject-storage-");
  const date = "2026-09-19";
  const autoBody = "auto snapshot";
  writeDaily(root, date, autoBody);
  const onDisk = readFileSync(join(root, datedMemory(date)), "utf8");

  // The full auto region survives on disk; injection reads a SMALLER projection of it.
  assert.ok(onDisk.includes(AUTO_MARK), "auto region on disk");
  assert.ok(onDisk.includes("auto snapshot"), "auto body on disk (never injected)");
  const projected = projectDailyForInjection(onDisk, {
    pinnedBudget: DAILY_PINNED_INJECT_TODAY,
    filePath: datedMemory(date),
  });
  assert.ok(!projected.includes("auto snapshot"), "auto body is not injected");

  // Re-running writeDaily on the same input is byte-identical (write path is untouched).
  const root2 = makeTempDir("pd-inject-storage2-");
  writeDaily(root2, date, autoBody);
  assert.equal(readFileSync(join(root2, datedMemory(date)), "utf8"), onDisk);

  // And boundedWrite under budget stays byte-identical (the primitive is unchanged).
  const p = join(root, "n.md");
  const content = "# n\n\n- a\n- b\n";
  boundedWrite({ path: p, content, budgetChars: 5000 });
  assert.equal(readFileSync(p, "utf8"), content);
});

test("headers exported here match what composeBanner emits (drift guard)", async () => {
  const { composeBanner } = await import("../hooks/session-banner.mjs");
  assert.ok(composeBanner({ gameMemory: "x" }).includes(GAME_MEMORY_HEADER));
  assert.ok(composeBanner({ sessionNotes: "x" }).includes(SESSION_NOTES_HEADER));
  assert.ok(
    composeBanner({ todayLog: { date: "2026-09-19", content: "x" } }).includes(
      sessionLogHeader("2026-09-19"),
    ),
  );
  assert.equal(SESSIONSTART_INJECTION_CEILING, 9000);
});
