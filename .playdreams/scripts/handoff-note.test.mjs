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

test("the branch and the ledger's stage are derived; absent signals leave no field", () => {
  const scope = {
    stage: "discovery",
    lane: "production",
    gates: { A_artDirection: { status: "pending" } },
  };
  assert.deepEqual(deriveHandoff({ root: repo(), scope }), {
    state: "stage=discovery, gate A pending",
    where: "branch main",
  });
  assert.deepEqual(deriveHandoff({ root: makeTempDir("ph-h-"), scope: null }), {});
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

test("the session's words outlive a new save for 12 hours, then only what is derived stays", () => {
  const root = repo();
  const at = (hours) => new Date(Date.UTC(2026, 11, 1, hours));
  setTyped(root, { goal: "Ship v1.180.0", where: "in the shop scene" }, { now: at(1) });
  assert.deepEqual(writeHandoff(root, { now: at(12), scope: null }), {
    goal: "Ship v1.180.0",
    where: "in the shop scene",
  });
  assert.deepEqual(writeHandoff(root, { now: at(25), scope: null }), { where: "branch main" });
  const { meta } = parseHandoff(readFileSync(join(root, HANDOFF_NOTE), "utf8"));
  assert.equal(meta.via, "compaction");
  assert.deepEqual(meta.typed, []);
});

test("setTyped refuses an unknown field and an empty set", () => {
  const root = repo();
  assert.throws(() => setTyped(root, { mood: "x" }), /unknown field/);
  assert.throws(() => setTyped(root, {}), /no field/);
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
  writeHandoff(root, { trigger: "manual" });
  const parts = gather(root, new Date());
  assert.match(parts.handoff.header, /^=== WHERE YOU LEFT OFF \(saved .+, manual\) ===$/);
  const banner = composeBanner({ ...parts, scopeSummary: "[scope] x", gameMemory: "facts" });
  const at = banner.indexOf("=== WHERE YOU LEFT OFF");
  assert.ok(at >= 0 && at < banner.indexOf("=== SCOPE STATE"), banner);
  assert.ok(memoryContext(root).startsWith("=== WHERE YOU LEFT OFF"));
  assert.equal(gather(makeTempDir("ph-h-none-"), new Date()).handoff, undefined);
});

test("the PreCompact save writes the note too", async () => {
  const { main } = await import("../hooks/precompact-save.mjs");
  const root = repo({ branch: "feat/x" });
  await main({ root });
  const { fields, meta } = parseHandoff(readFileSync(join(root, HANDOFF_NOTE), "utf8"));
  assert.equal(fields.where, "branch feat/x");
  assert.equal(meta.via, "compaction");
});

test("writeHandoff carries the record-derived game fields it is given; none given, none written", () => {
  const root = makeTempDir("ph-handoff-game-");
  const game = { launch: "godot --path game", spend: "2026-12: billed $0.40 · held $0.00" };
  const f = writeHandoff(root, { game });
  assert.equal(f.launch, "godot --path game");
  const note = readFileSync(join(root, HANDOFF_NOTE), "utf8");
  assert.match(note, /^- launch: godot --path game$/m);
  assert.match(note, /^- spend: 2026-12: billed \$0\.40/m);
  assert.equal(parseHandoff(note).fields.launch, "godot --path game");
  const bare = makeTempDir("ph-handoff-bare-");
  assert.doesNotMatch(formatHandoff(writeHandoff(bare)), /launch|spend/);
});
