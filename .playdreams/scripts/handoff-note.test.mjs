import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deriveHandoff,
  formatHandoff,
  gitBranchAt,
  HANDOFF_FIELDS,
  HANDOFF_MAX_CHARS,
  injectHandoff,
  parseHandoff,
  setTyped,
  writeHandoff,
} from "./handoff-note.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HANDOFF_NOTE } from "./paths.mjs";

const user = (text) => ({ role: "user", text, toolLines: [], tools: [] });
const asst = (text, toolLines = []) => ({ role: "assistant", text, toolLines, tools: [] });

function repo({ branch = "main", worktree = null } = {}) {
  const root = makeTempDir("ph-handoff-");
  mkdirSync(join(root, ".git"), { recursive: true });
  writeFileSync(join(root, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
  if (worktree) {
    const admin = join(root, ".git", "worktrees", worktree.name);
    mkdirSync(admin, { recursive: true });
    writeFileSync(join(admin, "HEAD"), `ref: refs/heads/${worktree.branch}\n`);
    const wt = join(root, ".worktrees", worktree.name);
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, ".git"), `gitdir: ${admin.replace(/\\/g, "/")}\n`);
  }
  return root;
}

const SESSION = [
  user("Add the handoff note to the PreCompact hook and show it at SessionStart."),
  asst("Reading the hooks first.\nBash(command: cd C:/r/.worktrees/grill-x && ls)", [
    "Bash(command: cd C:/r/.worktrees/grill-x && ls)",
  ]),
  user("Also keep it under a few hundred chars."),
  asst(
    "Wrote the formatter and its tests.\nEdit(file_path: C:/r/.playdreams/scripts/handoff-note.mjs, old_string: a)\nNext step: wire it into session-banner.mjs\nBlocked on the owner's call about the field names.\nShould the header say WHERE YOU LEFT OFF?",
    ["Edit(file_path: C:/r/.playdreams/scripts/handoff-note.mjs, old_string: a)"],
  ),
];

test("the field set is fixed and ordered", () => {
  // Blue track B grew the set by the four record-derived game fields, appended after `where`.
  assert.deepEqual(HANDOFF_FIELDS, [
    "goal",
    "state",
    "next",
    "waiting",
    "blockers",
    "where",
    "launch",
    "lastVerified",
    "spend",
    "knownIssue",
  ]);
});

test("branch is read from .git/HEAD without spawning git; worktree via its gitdir file", () => {
  const root = repo({ branch: "main", worktree: { name: "grill-x", branch: "feat/grill-x" } });
  assert.equal(gitBranchAt(root), "main");
  assert.equal(gitBranchAt(join(root, ".worktrees", "grill-x")), "feat/grill-x");
  assert.equal(gitBranchAt(makeTempDir("ph-handoff-nogit-")), null);
});

test("derives every field deterministically from the transcript tail, git and the ledger", () => {
  const root = repo({ worktree: { name: "grill-x", branch: "feat/grill-x" } });
  const scope = {
    stage: "discovery",
    lane: "production",
    gates: { A_artDirection: { status: "pending" } },
  };
  const f = deriveHandoff({ messages: SESSION, root, scope });
  assert.match(f.goal, /^Add the handoff note to the PreCompact hook/);
  assert.match(f.state, /stage=discovery, gate A pending/);
  assert.match(f.state, /Wrote the formatter and its tests\./);
  assert.equal(f.next, "wire it into session-banner.mjs");
  assert.equal(f.waiting, "Should the header say WHERE YOU LEFT OFF?");
  assert.match(f.blockers, /Blocked on the owner's call/);
  assert.match(f.where, /branch main/);
  assert.match(f.where, /\.worktrees\/grill-x \(feat\/grill-x\)/);
  assert.match(f.where, /handoff-note\.mjs/);
});

test("absent signals produce absent fields, never filler; next falls back to the last ask", () => {
  const f = deriveHandoff({
    messages: [user("Fix the flaky smoke test please."), asst("Done.")],
    root: makeTempDir("ph-h-"),
  });
  assert.equal(f.waiting, undefined);
  assert.equal(f.blockers, undefined);
  assert.equal(f.next, "continue: Fix the flaky smoke test please.");
});

test("format -> parse round-trips and stays under the cap even with huge inputs", () => {
  const long = "x".repeat(5000);
  const text = formatHandoff(Object.fromEntries(HANDOFF_FIELDS.map((k) => [k, long])), {
    saved: "2026-11-04T10:00:00.000Z",
    via: "compaction",
  });
  assert.ok(text.length <= HANDOFF_MAX_CHARS, `${text.length} > ${HANDOFF_MAX_CHARS}`);
  const { fields, meta } = parseHandoff(text);
  assert.deepEqual(Object.keys(fields), HANDOFF_FIELDS);
  assert.equal(meta.via, "compaction");
});

test("writeHandoff lands the note at HANDOFF_NOTE through the bounded write", () => {
  const root = repo();
  writeHandoff(root, { messages: SESSION, transcriptPath: "/t/a.jsonl", trigger: "compaction" });
  const { fields, meta } = parseHandoff(readFileSync(join(root, HANDOFF_NOTE), "utf8"));
  assert.equal(fields.next, "wire it into session-banner.mjs");
  assert.equal(meta.transcript, "a.jsonl");
});

test("typed fields from the session survive a re-derive until the user asks something new", () => {
  const root = repo();
  setTyped(
    root,
    { goal: "Ship v1.180.0", next: "run the full suite" },
    { messages: SESSION, transcriptPath: "/t/a.jsonl" },
  );
  // Same transcript, no new user message: the session's words win.
  writeHandoff(root, { messages: SESSION, transcriptPath: "/t/a.jsonl", trigger: "compaction" });
  let f = parseHandoff(readFileSync(join(root, HANDOFF_NOTE), "utf8")).fields;
  assert.equal(f.goal, "Ship v1.180.0");
  assert.equal(f.next, "run the full suite");
  // A new user ask: typed `next` is stale and gives way; the goal holds for the same session.
  const later = [...SESSION, user("Now do the WHATS-NEW entry."), asst("Writing it.")];
  writeHandoff(root, { messages: later, transcriptPath: "/t/a.jsonl", trigger: "compaction" });
  f = parseHandoff(readFileSync(join(root, HANDOFF_NOTE), "utf8")).fields;
  assert.equal(f.goal, "Ship v1.180.0");
  assert.equal(f.next, "continue: Now do the WHATS-NEW entry.");
  // Another session: nothing typed carries over.
  writeHandoff(root, { messages: later, transcriptPath: "/t/b.jsonl", trigger: "compaction" });
  f = parseHandoff(readFileSync(join(root, HANDOFF_NOTE), "utf8")).fields;
  assert.match(f.goal, /^Add the handoff note/);
});

test("setTyped refuses an unknown field and an empty set", () => {
  const root = repo();
  assert.throws(() => setTyped(root, { mood: "x" }, { messages: [] }), /unknown field/);
  assert.throws(() => setTyped(root, {}, { messages: [] }), /no field/);
});

test("injectHandoff gives the SessionStart section, small, without the meta comment", () => {
  const text = formatHandoff(
    { goal: "g", next: "n" },
    { saved: "2026-11-04T10:22:00.000Z", via: "manual" },
  );
  const s = injectHandoff(text);
  assert.equal(s.header, "=== WHERE YOU LEFT OFF (saved 2026-11-04 10:22 UTC, manual) ===");
  assert.equal(s.content, "- goal: g\n- next: n");
  assert.equal(injectHandoff(""), null);
  assert.equal(injectHandoff("<!-- handoff saved=x -->\n"), null);
});

test("SessionStart prints the note FIRST among memory parts (production banner and web track)", async () => {
  const { composeBanner, gather } = await import("../hooks/session-banner.mjs");
  const { memoryContext } = await import("../hooks/session-memory.mjs");
  const root = repo();
  writeHandoff(root, { messages: SESSION, transcriptPath: "/t/a.jsonl", trigger: "manual" });
  const parts = gather(root, new Date());
  assert.match(parts.handoff.header, /^=== WHERE YOU LEFT OFF \(saved .+, manual\) ===$/);
  const banner = composeBanner({ ...parts, scopeSummary: "[scope] x", gameMemory: "facts" });
  const at = banner.indexOf("=== WHERE YOU LEFT OFF");
  assert.ok(at >= 0 && at < banner.indexOf("=== SCOPE STATE"), banner);
  assert.ok(memoryContext(root).startsWith("=== WHERE YOU LEFT OFF"));
  assert.equal(gather(makeTempDir("ph-h-none-"), new Date()).handoff, undefined);
});

test("the PreCompact save writes the note too, even with no transcript", async () => {
  const { main } = await import("../hooks/precompact-save.mjs");
  const root = repo({ branch: "feat/x" });
  await main({ root });
  const { fields, meta } = parseHandoff(readFileSync(join(root, HANDOFF_NOTE), "utf8"));
  assert.equal(fields.where, "branch feat/x");
  assert.equal(meta.via, "compaction");
});

test("goal: the LATEST request that starts a new task, not the session's first", () => {
  const msgs = [
    user("Check the insights and lessons that were sent to the server, and triage them."),
    asst("Triaged 12 insights."),
    user("Now add the grill-me questioning style and the handoff note to the harness."),
    asst("On it."),
    user("[SYSTEM NOTIFICATION - NOT USER INPUT] background task finished with exit code 0"),
    user("$ node test-run.mjs --full\n# pass 9457\n# fail 19"),
  ];
  const f = deriveHandoff({ messages: msgs, root: makeTempDir("ph-h-goal-"), scope: null });
  assert.equal(
    f.goal,
    "Now add the grill-me questioning style and the handoff note to the harness.",
  );
});

test("goal: an acknowledgement after a request keeps the goal on that request", () => {
  for (const ack of [
    "yes",
    "ok, proceed",
    "go ahead",
    "fix these",
    "Sounds good, do it.",
    "Also make the retry count three, not five.",
  ]) {
    const msgs = [
      user("Fix the flaky boot smoke test in the match-3 template."),
      asst("Plan: retry the scene load. Should I proceed?"),
      user(ack),
    ];
    const f = deriveHandoff({ messages: msgs, root: makeTempDir("ph-h-ack-"), scope: null });
    assert.equal(f.goal, "Fix the flaky boot smoke test in the match-3 template.", ack);
  }
});

test("goal: a single-request session uses that request; only acks falls back to the first", () => {
  const one = [user("Port the tile renderer to the new atlas format."), asst("Done.")];
  assert.equal(
    deriveHandoff({ messages: one, root: makeTempDir("ph-h-one-"), scope: null }).goal,
    "Port the tile renderer to the new atlas format.",
  );
  const acks = [user("ok go ahead now"), asst("x"), user("yes please")];
  assert.equal(
    deriveHandoff({ messages: acks, root: makeTempDir("ph-h-acks-"), scope: null }).goal,
    "ok go ahead now",
  );
});

test("writeHandoff carries the record-derived game fields it is given; none given, none written", () => {
  const root = makeTempDir("ph-handoff-game-");
  const game = { launch: "godot --path game", spend: "2026-12: billed $0.40 · held $0.00" };
  const f = writeHandoff(root, { messages: SESSION, game });
  assert.equal(f.launch, "godot --path game");
  const note = readFileSync(join(root, HANDOFF_NOTE), "utf8");
  assert.match(note, /^- launch: godot --path game$/m);
  assert.match(note, /^- spend: 2026-12: billed \$0\.40/m);
  assert.equal(parseHandoff(note).fields.launch, "godot --path game");
  const bare = makeTempDir("ph-handoff-bare-");
  assert.doesNotMatch(formatHandoff(writeHandoff(bare, { messages: SESSION })), /launch|spend/);
});
