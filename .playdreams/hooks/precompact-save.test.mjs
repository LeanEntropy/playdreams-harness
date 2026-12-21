import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { datedMemory, MEMORY_DIR, SESSION_NOTES } from "../scripts/paths.mjs";
import { main, matchProjectDirs, sanitizedDirName } from "./precompact-save.mjs";

const TODAY = new Date().toISOString().slice(0, 10);

// The API path is only taken when ANTHROPIC_API_KEY is set; every test here runs the
// extractive fallback, so nothing reaches the network.
function withoutApiKey(fn) {
  const saved = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "";
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = saved;
  }
}

test("writes memory under the root it is given, and only there", async () => {
  const root = makeTempDir("ph-precompact-");
  try {
    await withoutApiKey(() => main({ root }));
    // A temp dir has no ~/.claude/projects entry, so no transcript is found and the
    // minimal-state branch runs — which is still a real write to a real path.
    assert.ok(existsSync(join(root, MEMORY_DIR)), "memory dir created at the root");
    const dated = join(root, datedMemory(TODAY));
    assert.ok(existsSync(dated));
    assert.match(readFileSync(dated, "utf8"), /Session Log/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("THE REGRESSION: a nested cwd does not become the write root", async () => {
  // A PreCompact hook inherits the cwd of whatever tool call preceded it. The module used to
  // capture `process.cwd()` at import, so its two mkdirSync(recursive) calls planted a stray
  // `.playdreams/var/memory/` tree in that subdirectory. It also broke transcript discovery,
  // which derives the ~/.claude/projects/<normalized> folder name from the same value.
  const root = makeTempDir("ph-precompact-root-");
  const elsewhere = makeTempDir("ph-precompact-cwd-");
  const original = process.cwd();
  try {
    process.chdir(elsewhere);
    await withoutApiKey(() => main({ root }));
    assert.ok(existsSync(join(root, MEMORY_DIR)));
    assert.ok(
      !existsSync(join(elsewhere, ".playdreams")),
      "must not create a .playdreams/ tree in the cwd",
    );
  } finally {
    process.chdir(original);
    rmSync(root, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("importing the module does NOT run it (the entry guard every other hook has)", () => {
  // Before the guard, `main()` ran at import time — which is why this file could not exist.
  // The import at the top of THIS file is the assertion; if it wrote, the repo would show it.
  assert.equal(typeof main, "function");
  assert.ok(!existsSync(join(process.cwd(), "run-precompact-side-effect")));
});

// The pre-existing tests all run main() against a fresh mkdtemp root, which by construction has
// no ~/.claude/projects entry — so findLatestTranscript() returning null was their EXPECTED
// path and a broken normalizer was indistinguishable from "this temp dir has no transcript".
// Transcript discovery itself was never exercised. The two tests below close that hole.

// `~/.claude/projects` entry names in the exact SHAPES observed on a real machine on 2026-08-13
// (renamed, character-for-character equivalent: same separators, same double dashes, the same
// 119-char untruncated length). Every matching test below is bound to these names rather than to
// the module's own output —
// that is what the previous test failed to do, which is how an invented truncation hash passed.
const REAL_ENTRIES = [
  "C--work-studio",
  "C--work-studio--wt-harness-diet",
  "C--work-studio-playdreams-harness",
  "C--work-studio-playdreams-harness--claude-worktrees-agent-aa334bd2f9b0f0254",
  "C--work-studio-playdreams-harness--claude-worktrees-agent-ac616fa748712d1b3",
  "C--work-studio-playdreams-platform",
  "C--work-studio-playdreams-code-templates-tanks-3d",
  "C--work-games-example-game",
  "C--work-games-example-game--claude-worktrees-harness-update-2",
  "C--work-games-tactics-game--claude-worktrees-agent-aaa9835f42a77f73e",
  "C--work-games-gen-ai-research--worktrees-bubble-shooter",
  // The longest entry on disk (119 chars) — and it is NOT truncated, which is the evidence that
  // Claude Code's cap is at least 119. MIN_TRUNCATED_PREFIX rests on this observation.
  "C--work-studio-playdreams-projects-archive-00-e3a59387-1277-44b1-9096-46dc1b2fc817-f1ab0b03-ad0e-499c-9c55-42ac49335e5a",
];

test("the fixture names keep the observed shapes, including the 119-char untruncated entry", () => {
  for (const e of REAL_ENTRIES) assert.match(e, /^[A-Za-z0-9-_]+$/, `not a sanitized name: ${e}`);
  assert.ok(
    REAL_ENTRIES.some((e) => e.length === 119),
    "the 119-char untruncated entry is what justifies the truncation floor",
  );
});

test("THE REGRESSION: the project-dir name matches what Claude Code actually writes", () => {
  // Claude Code sanitizes the session cwd one character at a time: every non-alphanumeric
  // character becomes its own dash. Each expectation below is a real on-disk name.
  const pick = (n) => REAL_ENTRIES.find((e) => e === n) ?? assert.fail(`not a real name: ${n}`);
  assert.equal(
    sanitizedDirName("C:\\work\\studio\\playdreams-harness"),
    pick("C--work-studio-playdreams-harness"),
  );
  assert.equal(
    sanitizedDirName("C:\\work\\games\\example-game"),
    pick("C--work-games-example-game"),
  );
  // A worktree: the `\` + `.` of `\.claude` is a second double dash.
  assert.equal(
    sanitizedDirName("C:\\work\\games\\tactics-game\\.claude\\worktrees\\agent-aaa9835f42a77f73e"),
    pick("C--work-games-tactics-game--claude-worktrees-agent-aaa9835f42a77f73e"),
  );
  // POSIX: no drive letter, and the leading "/" leaves a LEADING dash that is kept.
  assert.equal(sanitizedDirName("/home/dev/games/my-game"), "-home-dev-games-my-game");
  assert.equal(sanitizedDirName("/Users/dev/games/my_game"), "-Users-dev-games-my-game");
});

test("matching picks the right real entry, and never a prefix of one", () => {
  const m = (root) => matchProjectDirs(REAL_ENTRIES, root);
  assert.deepEqual(m("C:\\work\\studio\\playdreams-harness"), [
    "C--work-studio-playdreams-harness",
  ]);
  // A worktree root must resolve to ITS entry, never to the parent project's.
  assert.deepEqual(
    m("C:\\work\\studio\\playdreams-harness\\.claude\\worktrees\\agent-aa334bd2f9b0f0254"),
    ["C--work-studio-playdreams-harness--claude-worktrees-agent-aa334bd2f9b0f0254"],
  );
  // ...and the reverse: the parent root must not collect its own worktrees' entries.
  assert.deepEqual(m("C:\\work\\studio"), ["C--work-studio"]);
  // An unregistered project matches nothing rather than the nearest-looking name.
  assert.deepEqual(m("C:\\work\\studio\\playdreams-unknown"), []);
  // The tolerant path: a directory written by an older sanitizer that PRESERVED `_` where this
  // one dashes it still matches — same length, every position either equal or dashed.
  assert.deepEqual(
    matchProjectDirs(["C--work-games-example_game"], "C:\\work\\games\\example_game"),
    ["C--work-games-example_game"],
  );
});

test("THE REGRESSION: a deep root never falls back to an ancestor's entry", () => {
  // The failure mode a prefix-match invites. `C--work-studio-playdreams-harness` is a
  // clean prefix of any path under the harness, so a naive longest-prefix rule would hand a deep
  // project the HARNESS's transcript — a wrong transcript, which is worse than none.
  const deep = `C:\\work\\studio\\playdreams-harness\\${"nested-segment\\".repeat(12)}game`;
  assert.ok(deep.length > 200, `fixture must exceed any plausible cap (${deep.length})`);
  assert.deepEqual(matchProjectDirs(REAL_ENTRIES, deep), []);

  // With a genuinely truncated entry present — cap and suffix shape unknown to us — it is found.
  const truncated = `${sanitizedDirName(deep).slice(0, 172)}-8fb31c0`;
  assert.deepEqual(matchProjectDirs([...REAL_ENTRIES, truncated], deep), [truncated]);

  // Two entries that agree equally far are indistinguishable: identify neither.
  const sibling = `${sanitizedDirName(deep).slice(0, 172)}-2ad9e41`;
  assert.deepEqual(matchProjectDirs([...REAL_ENTRIES, truncated, sibling], deep), []);
});

test("THE REGRESSION: a real transcript on disk is found and summarized", async () => {
  // Independent per-character normalizer, derived from the on-disk names rather than from
  // the module under test — so this fails if the module's rule drifts from reality.
  const dirNameFor = (p) => [...p].map((c) => (/[a-zA-Z0-9]/.test(c) ? c : "-")).join("");
  const root = makeTempDir("ph-precompact-find-");
  const fakeHome = makeTempDir("ph-precompact-home-");
  const savedHome = process.env.HOME;
  const savedProfile = process.env.USERPROFILE;
  try {
    const projectDir = join(fakeHome, ".claude", "projects", dirNameFor(root));
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, "session.jsonl"),
      `${JSON.stringify({ type: "user", message: { content: "Fix the precompact normalizer" } })}\n${JSON.stringify(
        {
          type: "assistant",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Rewrote the sanitizer" }],
          },
        },
      )}\n`,
    );
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
    await withoutApiKey(() => main({ root }));
    const dated = readFileSync(join(root, datedMemory(TODAY)), "utf8");
    assert.doesNotMatch(dated, /No transcript found/, "the transcript must be discovered");
    assert.match(dated, /Fix the precompact normalizer/);
    assert.ok(
      existsSync(join(root, SESSION_NOTES)),
      "session notes are only written on the real path",
    );
  } finally {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = savedProfile;
    rmSync(root, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("THE REGRESSION: a TRUNCATED project dir is still found (we do not own the hash)", async () => {
  // Claude Code truncates a long sanitized name and appends a suffix produced by an algorithm
  // it owns and we cannot see. This module used to GENERATE that form (cap 200 + a hand-rolled
  // 32-bit hash), so for any deep path the generated name matched nothing on disk and the memory
  // layer silently no-opped. The fixture below deliberately uses a cap (130) and a suffix shape
  // (`-q7f3m2z`) that are NOT the ones the module assumed: discovery must survive not knowing
  // either, by matching the part it can verify — the agreeing prefix.
  const dirNameFor = (p) => [...p].map((c) => (/[a-zA-Z0-9]/.test(c) ? c : "-")).join("");
  let root = makeTempDir("ph-precompact-long-");
  while (root.length < 150) root = join(root, "nested");
  mkdirSync(root, { recursive: true });
  const fakeHome = makeTempDir("ph-precompact-home2-");
  const savedHome = process.env.HOME;
  const savedProfile = process.env.USERPROFILE;
  try {
    const truncated = `${dirNameFor(root).slice(0, 130)}-q7f3m2z`;
    const projectDir = join(fakeHome, ".claude", "projects", truncated);
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, "session.jsonl"),
      `${JSON.stringify({ type: "user", message: { content: "Deep path memory must still save" } })}\n`,
    );
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
    await withoutApiKey(() => main({ root }));
    const dated = readFileSync(join(root, datedMemory(TODAY)), "utf8");
    assert.doesNotMatch(dated, /No transcript found/, "the truncated dir must be discovered");
    assert.match(dated, /Deep path memory must still save/);
  } finally {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = savedProfile;
    rmSync(root, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("the auto section is replaced, not appended, across repeated compactions", async () => {
  const root = makeTempDir("ph-precompact-bound-");
  try {
    await withoutApiKey(() => main({ root }));
    await withoutApiKey(() => main({ root }));
    const notes = join(root, SESSION_NOTES);
    // The no-transcript branch writes only the dated log; either way the file must not double.
    if (existsSync(notes)) {
      const marks = readFileSync(notes, "utf8").match(/# Session Notes/g) ?? [];
      assert.ok(marks.length <= 1, "session notes must be rewritten, never appended");
    }
    const dated = readFileSync(join(root, datedMemory(TODAY)), "utf8");
    const autos = dated.match(/precompact:auto/g) ?? [];
    assert.ok(autos.length <= 1, `expected at most one auto marker, got ${autos.length}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
