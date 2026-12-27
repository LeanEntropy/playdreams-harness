// @policy-test
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path, { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { GAME_CODE_EXTS, knowledgeInventory } from "../scripts/knowledge-paths.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import {
  eventFromHookInput,
  GAME_CODE_AUTHOR_TOOLS,
  KNOWLEDGE_CHANGE_TOOLS,
  KNOWLEDGE_IF_PATHS,
  KNOWLEDGE_READ_TOOLS,
  knowledgeHookFilters,
  lastChangeAt,
  readSucceeded,
  withReuse,
} from "./log-knowledge.mjs";

const ROOT = process.platform === "win32" ? "C:/projects/game" : "/projects/game"; // absolute here
const read = (file, resp = { file: { filePath: file, content: "x" } }) => ({
  tool_name: "Read",
  tool_input: { file_path: file },
  tool_response: resp,
  session_id: "s1",
  cwd: ROOT,
});

test("only the read and change tools are in scope", () => {
  assert.ok(KNOWLEDGE_READ_TOOLS.has("Read"));
  assert.ok(KNOWLEDGE_CHANGE_TOOLS.has("Edit"));
  assert.ok(KNOWLEDGE_CHANGE_TOOLS.has("Write"));
  assert.ok(KNOWLEDGE_CHANGE_TOOLS.has("MultiEdit"));
  assert.equal(KNOWLEDGE_READ_TOOLS.has("Bash"), false);
});

test("a SUCCESSFUL read of a knowledge path yields one read event", () => {
  const e = eventFromHookInput(read(`${ROOT}/.playdreams/agent-extensions/_telemetry.md`), ROOT);
  assert.deepEqual(e, {
    event: "read",
    path: ".playdreams/agent-extensions/_telemetry.md",
    docKind: "extension",
    ok: true,
    session: "s1",
  });
});

test("a FAILED read is recorded as ok:false — an attempt is not a read", () => {
  const failed = read(`${ROOT}/docs/GDD.md`, {
    isError: true,
    content: [{ type: "text", text: "File does not exist." }],
  });
  assert.equal(eventFromHookInput(failed, ROOT).ok, false);
  const stringErr = read(
    `${ROOT}/docs/GDD.md`,
    "<tool_use_error>File does not exist</tool_use_error>",
  );
  assert.equal(eventFromHookInput(stringErr, ROOT).ok, false);
});

test("readSucceeded is the whole success rule, and defaults to success", () => {
  assert.equal(readSucceeded({ file: { content: "x" } }), true);
  assert.equal(readSucceeded("some file text"), true);
  assert.equal(readSucceeded(undefined), true);
  assert.equal(readSucceeded({ isError: true }), false);
  assert.equal(readSucceeded({ error: "boom" }), false);
  assert.equal(readSucceeded({ content: [{ type: "text", text: "<tool_use_error>x" }] }), false);
});

test("a non-knowledge path and an out-of-scope tool yield nothing at all", () => {
  assert.equal(eventFromHookInput(read(`${ROOT}/Game/scripts/board.gd`), ROOT), null);
  assert.equal(
    eventFromHookInput({ tool_name: "Bash", tool_input: { command: "ls" } }, ROOT),
    null,
  );
  assert.equal(eventFromHookInput({}, ROOT), null);
  assert.equal(eventFromHookInput(null, ROOT), null);
});

test("an Edit/Write/MultiEdit of a knowledge path yields a change event", () => {
  const e = eventFromHookInput(
    {
      tool_name: "Edit",
      tool_input: { file_path: `${ROOT}/.playdreams/skills/boot-smoke/SKILL.md` },
      session_id: "s2",
    },
    ROOT,
  );
  assert.deepEqual(e, {
    event: "change",
    path: ".playdreams/skills/boot-smoke/SKILL.md",
    docKind: "skill",
    ok: true,
    session: "s2",
  });
  // A change is recorded regardless of the tool_response shape — there is no partial edit.
  const w = eventFromHookInput(
    { tool_name: "Write", tool_input: { file_path: "CLAUDE.md" }, session_id: "s2" },
    ROOT,
  );
  assert.equal(w.event, "change");
  assert.equal(w.docKind, "doctrine");
});

// ── reuse-after-change ────────────────────────────────────────────────────────
const logWith = (lines) => {
  const dir = makeTempDir("knowledge-log-");
  const p = join(dir, "telemetry.jsonl");
  writeFileSync(p, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return p;
};

test("lastChangeAt finds the MOST RECENT change of exactly that path", () => {
  const p = logWith([
    { ts: "2026-09-01T00:00:00Z", kind: "knowledge", event: "change", path: "docs/GDD.md" },
    { ts: "2026-09-01T01:00:00Z", kind: "knowledge", event: "change", path: "docs/OTHER.md" },
    { ts: "2026-09-02T00:00:00Z", kind: "knowledge", event: "change", path: "docs/GDD.md" },
    { ts: "2026-09-03T00:00:00Z", kind: "knowledge", event: "read", path: "docs/GDD.md" },
  ]);
  assert.equal(lastChangeAt("docs/GDD.md", p), "2026-09-02T00:00:00Z");
  assert.equal(lastChangeAt("docs/NEVER.md", p), null);
  assert.equal(lastChangeAt("docs/GDD.md", join(makeTempDir("nolog-"), "telemetry.jsonl")), null);
});

test("a path that never changed is NOT a substring false-positive", () => {
  const p = logWith([
    { ts: "2026-09-01T00:00:00Z", kind: "knowledge", event: "change", path: "docs/GDD.md" },
  ]);
  assert.equal(lastChangeAt("GDD.md", p), null);
});

test("a successful read AFTER a change carries reuseAfterChange + the change ts", () => {
  const p = logWith([
    { ts: "2026-09-02T00:00:00Z", kind: "knowledge", event: "change", path: "docs/GDD.md" },
  ]);
  const e = withReuse({ event: "read", path: "docs/GDD.md", docKind: "doc", ok: true }, p);
  assert.equal(e.reuseAfterChange, true);
  assert.equal(e.changedAt, "2026-09-02T00:00:00Z");
});

test("reuse is claimed for nothing else — a failed read, a change, an unchanged path", () => {
  const p = logWith([
    { ts: "2026-09-02T00:00:00Z", kind: "knowledge", event: "change", path: "docs/GDD.md" },
  ]);
  const failed = withReuse({ event: "read", path: "docs/GDD.md", ok: false }, p);
  assert.equal(failed.reuseAfterChange, undefined);
  const change = withReuse({ event: "change", path: "docs/GDD.md", ok: true }, p);
  assert.equal(change.reuseAfterChange, undefined);
  const fresh = withReuse({ event: "read", path: "docs/NEW.md", ok: true }, p);
  assert.equal(fresh.reuseAfterChange, undefined);
});

// ── the settings.json coupling ────────────────────────────────────────────────
// A hook `if` condition is evaluated BEFORE the process spawns (Claude Code >= 2.1.85 —
// https://code.claude.com/docs/en/hooks.md), which is what keeps this hook off the hot path for
// the ~99% of Read calls that touch code. The cost of that win is a silent failure mode: an `if`
// pattern that no longer covers a knowledge root produces ZERO data and no error — and because an
// `if` is a PERMISSION RULE it names a TOOL too, so `Edit(docs/**)` is silently dead for a
// `Write`. Both halves are therefore DERIVED from the rule table and the tool sets here, and
// asserted against the shipped settings.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const settings = () =>
  JSON.parse(readFileSync(path.join(REPO_ROOT, ".claude", "settings.json"), "utf8"));
const knowledgeGroups = () =>
  settings().hooks.PostToolUse.filter((g) =>
    (g.hooks ?? []).some((h) => String(h.command).includes("log-knowledge.mjs")),
  );

test("the shipped if-filters are exactly one per (tool x knowledge root) the hook handles", () => {
  const groups = knowledgeGroups();
  assert.equal(groups.length, 3, "a read group, a change group and the game-code Write group");
  const filters = knowledgeHookFilters();
  const readGroup = groups.find((g) => g.matcher === "Read");
  const codeGroup = groups.find((g) => g.matcher === "Write");
  const changeGroup = groups.find((g) => g !== readGroup && g !== codeGroup);
  assert.ok(readGroup && changeGroup && codeGroup);

  // Every matcher alternative must be a tool the hook actually handles, and every handled tool
  // must appear in a matcher — otherwise a filter is either dead or missing.
  const matcherTools = (g) => new Set(String(g.matcher).split("|"));
  assert.deepEqual(matcherTools(readGroup), KNOWLEDGE_READ_TOOLS);
  assert.deepEqual(matcherTools(changeGroup), KNOWLEDGE_CHANGE_TOOLS);
  assert.deepEqual(matcherTools(codeGroup), GAME_CODE_AUTHOR_TOOLS);

  for (const [group, want, label] of [
    [readGroup, filters.read, "read"],
    [changeGroup, filters.change, "change"],
    [codeGroup, filters.authored, "authored game code"],
  ]) {
    assert.deepEqual(
      group.hooks.map((h) => h.if),
      want,
      `the ${label} if-conditions must mirror the tool set x KNOWLEDGE_RULES exactly — a missing one is silent data loss`,
    );
    for (const h of group.hooks) assert.equal(h.type, "command");
  }
});

test("the if-patterns are mutually disjoint — an overlap would double-count every read", () => {
  const pats = KNOWLEDGE_IF_PATHS;
  for (const a of pats)
    for (const b of pats) {
      if (a === b) continue;
      const prefix = b.replace(/\*+$/, "");
      assert.ok(
        !(prefix && a.startsWith(prefix) && !prefix.includes("**/")),
        `"${a}" is covered by "${b}" — both hooks would fire for the same file`,
      );
    }
  // ...and the knowledge filters never overlap the game-code ones, so a single Write of any file
  // in the tree spawns the hook exactly once. Decided against the real inventory, not by hand.
  const knowledge = knowledgeInventory(REPO_ROOT);
  assert.ok(knowledge.length > 20, "the inventory really enumerated the shipped knowledge");
  const both = knowledge.filter((k) => GAME_CODE_EXTS.some((e) => k.rel.endsWith(e)));
  assert.deepEqual(
    both.map((k) => k.rel),
    [],
    "a knowledge file with a game-code extension would match two if-filters at once",
  );
});

test("every shipped if-filter is a filter the hook would act on", () => {
  const all = knowledgeGroups().flatMap((g) => g.hooks.map((h) => h.if));
  assert.equal(
    all.length,
    15 * 4 + 5 + 1,
    "15 knowledge roots x 4 tools, plus 5 game-code extensions, plus the _bmad SKILL.md Read",
  );
  for (const cond of all) {
    const [, tool, pattern] = /^(\w+)\((.*)\)$/.exec(cond) ?? [];
    assert.ok(tool && pattern, `"${cond}" is not a permission rule`);
    const handled =
      KNOWLEDGE_READ_TOOLS.has(tool) ||
      KNOWLEDGE_CHANGE_TOOLS.has(tool) ||
      GAME_CODE_AUTHOR_TOOLS.has(tool);
    assert.ok(handled, `settings.json filters ${tool}, which log-knowledge.mjs ignores`);
  }
});

test("a Write of a game-code file records `authored`; an Edit of one records nothing", () => {
  const authored = eventFromHookInput({
    tool_name: "Write",
    tool_input: { file_path: "Game/scripts/bullets.gd" },
    session_id: "s2",
  });
  assert.deepEqual(authored, {
    event: "authored",
    path: "Game/scripts/bullets.gd",
    docKind: "game-code",
    ok: true,
    session: "s2",
  });
  // An Edit is a change to code that already existed — not evidence the system was written here.
  assert.equal(
    eventFromHookInput({ tool_name: "Edit", tool_input: { file_path: "Game/scripts/bullets.gd" } }),
    null,
  );
  // ...and a knowledge path still classifies as knowledge, never as game code.
  assert.equal(
    eventFromHookInput({ tool_name: "Write", tool_input: { file_path: "docs/GDD.md" } }).event,
    "change",
  );
});

// Phase 2.4: a skill loaded by reading its SKILL.md (a GDS workflow, a vendored skill) is a run.
test("a SKILL.md read is one skill run; the GDS workflow path is wired", async () => {
  const { skillLoadFromHookInput, SKILL_FILE_IF_PATHS } = await import("./log-knowledge.mjs");
  const gds = `${ROOT}/_bmad/gds/workflows/4-production/gds-investigate/SKILL.md`;
  assert.deepEqual(skillLoadFromHookInput(read(gds)), {
    via: "skill",
    name: "gds-investigate",
    outcome: "ok",
    loadedBy: "file",
    session: "s1",
  });
  assert.equal(
    skillLoadFromHookInput(read(`${ROOT}\\.claude\\skills\\validate\\SKILL.md`)).name,
    "validate",
  );
  assert.equal(
    skillLoadFromHookInput(
      read(`${ROOT}/_bmad/gds/workflows/4-production/gds-investigate/checklist.md`),
    ),
    null,
  );
  assert.equal(skillLoadFromHookInput(read(`${ROOT}/docs/SKILL.md`)), null);
  assert.equal(skillLoadFromHookInput(read(gds, "<tool_use_error>nope</tool_use_error>")), null);
  assert.ok(knowledgeHookFilters().read.includes(`Read(${SKILL_FILE_IF_PATHS[0]})`));
});

test("HOOK: loading gds-investigate by file path logs exactly one invocation per session", async () => {
  const { execFileSync } = await import("node:child_process");
  const { spawnEnvForTests } = await import("../scripts/lib/test-tmp.mjs");
  const { rmSync } = await import("node:fs");
  const root = makeTempDir("pd-skillfile-");
  const hook = fileURLToPath(new URL("./log-knowledge.mjs", import.meta.url));
  const payload = JSON.stringify({
    tool_name: "Read",
    tool_input: { file_path: `${root}/_bmad/gds/workflows/4-production/gds-investigate/SKILL.md` },
    tool_response: { file: { content: "x" } },
    session_id: "sess-a",
    cwd: root,
  });
  try {
    for (let i = 0; i < 2; i++)
      execFileSync(process.execPath, [hook], {
        input: payload,
        env: spawnEnvForTests(),
        windowsHide: true,
      });
    const rows = readFileSync(join(root, ".playdreams/var/tracking/telemetry.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((e) => e.kind === "tool-run");
    assert.equal(rows.length, 1, "a second read in the same session is not a second run");
    assert.equal(rows[0].name, "gds-investigate");
    assert.equal(rows[0].loadedBy, "file");
    assert.equal(rows[0].roleRev, "none");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
