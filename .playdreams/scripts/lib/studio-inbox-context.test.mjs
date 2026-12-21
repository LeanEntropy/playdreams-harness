import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeCheckouts } from "../playdreams-mcp/studio-testkit.mjs";
import {
  INBOX_INDEX_REL,
  mineChatIds,
  readInboxIndex,
  STUDIO_PRELOAD_HINT,
  unreadBanner,
  unreadCount,
  unreadHint,
} from "./studio-inbox-context.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const SRC = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "studio-inbox-context.mjs"),
  "utf8",
);

function project(index) {
  const root = makeTempDir("pd-inbox-");
  const file = join(root, INBOX_INDEX_REL);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof index === "string" ? index : JSON.stringify(index));
  return root;
}

test("a claimable message for this session yields one hint line", () => {
  const root = project({
    claimable: [{ chatId: "c1", targetLinkId: "lnk_a", targetSession: "S1" }],
    boundSessions: ["S1"],
    text: "make the flame brighter",
  });
  const hint = unreadHint(root, "S1");
  assert.equal(
    hint,
    `studio: unread artist message, call chat_read {session: S1}; ${STUDIO_PRELOAD_HINT}`,
  );
  assert.doesNotMatch(hint, /\n/);
  assert.doesNotMatch(hint, /flame/);
});

test("a message bound to another session yields no hint", () => {
  const root = project({
    claimable: [{ chatId: "c1", targetLinkId: "lnk_a", targetSession: "S2" }],
    boundSessions: ["S2"],
  });
  assert.equal(unreadHint(root, "S1"), null);
  assert.equal(unreadHint(root, "S1"), null, "an unbound S1 is still not hinted for S2's message");
});

test("an unbound message hints an unbound session and not a bound one", () => {
  const root = project({
    claimable: [{ chatId: "c1", targetLinkId: "lnk_a" }],
    boundSessions: ["S2"],
  });
  assert.match(unreadHint(root, "S1"), /chat_read \{session: S1\}/);
  assert.equal(unreadHint(root, "S2"), null);
  const nullTarget = project({ claimable: [{ chatId: "c1", targetSession: null }] });
  assert.match(unreadHint(nullTarget, "S3"), /S3/);
});

test("a missing or half-written index prints nothing and never throws", () => {
  assert.equal(unreadHint(makeTempDir("pd-inbox-"), "S1"), null);
  for (const bad of [
    '{"claimable": [{"chatId"',
    "",
    "null",
    "[]",
    '{"claimable": 7}',
    '{"claimable": [null, 3]}',
  ]) {
    const root = project(bad);
    assert.equal(unreadHint(root, "S1"), null, `index: ${bad}`);
    assert.equal(unreadBanner(root), null, `index: ${bad}`);
  }
  const root = project({ claimable: [{ chatId: "c1" }] });
  for (const sid of [undefined, null, "", 42, "S 1", "x\ny", "a".repeat(300)])
    assert.equal(unreadHint(root, sid), null, `session: ${String(sid)}`);
  assert.equal(unreadHint(undefined, "S1"), null);
});

test("the module never writes (static scan)", () => {
  assert.doesNotMatch(
    SRC,
    /\b(writeFile|appendFile|mkdir|rename|unlink|rm|copyFile|createWriteStream|open|truncate|chmod|utimes|symlink)(Sync)?\s*\(/,
  );
});

test("one studio: a session rooted in any worktree reads the primary tree's inbox index", () => {
  const { main, wt1, wt2 } = makeCheckouts();
  const file = join(main, INBOX_INDEX_REL);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ claimable: [{ chatId: "c1", targetSession: "S1" }] }));
  for (const root of [main, wt1, wt2]) {
    assert.deepEqual(mineChatIds(readInboxIndex(root), "S1"), ["c1"], root);
    assert.equal(unreadBanner(root), "studio: 1 unread", root);
  }
  rmSync(wt1, { recursive: true, force: true });
  assert.equal(readInboxIndex(wt1), null, "a vanished worktree reads nothing, no throw");
});

test("studio-inbox-context imports node builtins only", () => {
  const specs = [...SRC.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)].map(
    (m) => m[1],
  );
  assert.ok(specs.length > 0, "the scan sees the imports");
  for (const s of specs)
    assert.ok(
      s.startsWith("node:") && builtinModules.includes(s.slice(5)),
      `non-builtin import: ${s}`,
    );
});

test('session banner shows "studio: N unread" only when N > 0', () => {
  assert.equal(unreadBanner(makeTempDir("pd-inbox-")), null);
  assert.equal(unreadBanner(project({ claimable: [], boundSessions: ["S1"] })), null);
  const root = project({
    claimable: [
      { chatId: "c1", targetSession: "S1" },
      { chatId: "c2", targetSession: "S2" },
      { chatId: "c3" },
    ],
    boundSessions: ["S1", "S2"],
  });
  assert.equal(unreadCount(root), 3);
  assert.equal(unreadBanner(root), "studio: 3 unread");
});

test("pushProven: the sessions whose link confirmed a pushed message, strings only", () => {
  const root = project({ claimable: [], boundSessions: [], pushProven: ["S1", 3, null, "S2"] });
  assert.deepEqual(readInboxIndex(root).pushProven, ["S1", "S2"]);
  assert.deepEqual(readInboxIndex(project({ claimable: [] })).pushProven, []);
});

test("mineChatIds: the hint's matching rule, as chat ids", () => {
  const idx = {
    claimable: [
      { chatId: "c1", targetSession: "S1" },
      { chatId: "c2", targetSession: "S2" },
      { chatId: "c3" },
      { targetSession: "S1" },
    ],
    boundSessions: ["S2"],
  };
  assert.deepEqual(mineChatIds(idx, "S1"), ["c1", "c3"]);
  assert.deepEqual(mineChatIds(idx, "S2"), ["c2"]);
  assert.deepEqual(mineChatIds(null, "S1"), []);
  assert.deepEqual(mineChatIds(idx, "bad id"), []);
});

test("claudePid: a stale session on this process is mine; another process's is not", () => {
  const idx = {
    claimable: [
      { chatId: "c1", targetSession: "OLD", targetClaudePid: 42 },
      { chatId: "c2", targetSession: "OTHER", targetClaudePid: 7 },
    ],
    boundSessions: ["OLD", "OTHER"],
  };
  assert.deepEqual(mineChatIds(idx, "NEW", 42), ["c1"]);
  assert.deepEqual(mineChatIds(idx, "NEW", 9), []);
  assert.deepEqual(mineChatIds(idx, "NEW"), [], "no pid: today's rule");
  assert.deepEqual(mineChatIds(idx, "OLD"), ["c1"], "no pid, same session");
  const root = project(idx);
  assert.match(unreadHint(root, "NEW", 42), /chat_read \{session: NEW\}/);
  assert.equal(unreadHint(root, "NEW", null), null);
});

test("a row naming another Claude Code process never matches an unbound session of this one", () => {
  const idx = { claimable: [{ chatId: "c1", targetClaudePid: 77 }], boundSessions: [] };
  assert.deepEqual(mineChatIds(idx, "S", 42), []);
  assert.deepEqual(mineChatIds(idx, "S", 77), ["c1"]);
  assert.deepEqual(mineChatIds(idx, "S", null), ["c1"], "no pid known: the old rule");
});
