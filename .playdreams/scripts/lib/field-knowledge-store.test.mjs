// Store authenticity (Wave A2): selection reads only the store files the shipped index lists with a
// matching hash. A drifted or unlisted file is skipped and named once — the dispatch still proceeds.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { decide } from "../../hooks/memory-replay-gate.mjs";
import { onSubagentStart } from "../../hooks/memory-replay-start.mjs";
import { hashContent } from "../install-into.mjs";
import { BLOCK_OPEN, gatherSources } from "../memory-replay.mjs";
import { fingerprintOf } from "./field-knowledge-record.mjs";
import {
  authenticRead,
  indexText,
  parseStoreIndex,
  readStore,
  STORE_INDEX,
  storeHash,
} from "./field-knowledge-store.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const UNIVERSAL = ".playdreams/knowledge/civi/universal/all.jsonl";
const GENRE = ".playdreams/knowledge/civi/genre/casual/puzzle/solitaire-mahjong.jsonl";
const rec = (id, scope = "universal", genre = null) => {
  const r = {
    id,
    agent: "civi",
    scope,
    genre,
    engine: "any",
    kind: "rule",
    claim: `Record ${id} holds on every project in its scope, always.`,
    applyWhen: { stages: [], tags: [] },
    evidence: [{ type: "lesson", ref: "docs/x.md", hash: "abcdef1", outcome: "accepted" }],
    status: "approved",
    approvedBy: "owner",
    approvedVia: "kb-review:harness-dev/knowledge/reviews/2026-10-23-seed.kbids#L4",
    rev: 1,
    history: [],
    supersedes: null,
  };
  return `${JSON.stringify({ ...r, fingerprint: fingerprintOf(r) })}\n`;
};

test("the index hash is install-into's normalized hash (pinned, not imported)", () => {
  for (const t of ["a\n", "﻿a\r\nb\r\n", "  x  \n\n", "", '{"id":"fk-a-b"}\r\n'])
    assert.equal(storeHash(t), hashContent(t), JSON.stringify(t));
});

test("authenticRead: listed + matching passes; edited/unlisted/no-index is skipped ONCE", () => {
  const files = { [UNIVERSAL]: rec("fk-u-one") };
  const disk = { ...files, [STORE_INDEX]: indexText(files), "x/scope-state.json": "{}" };
  const skips = [];
  const read = authenticRead((rel) => disk[rel] ?? "", { onSkip: (s) => skips.push(s) });
  assert.equal(read(UNIVERSAL), files[UNIVERSAL]);
  assert.equal(read("x/scope-state.json"), "{}", "non-store paths pass through");
  assert.equal(read(GENRE), "", "absent file reads empty, no report");
  // CRLF checkout of the same bytes still matches.
  disk[UNIVERSAL] = files[UNIVERSAL].replace(/\n/g, "\r\n");
  assert.equal(read(UNIVERSAL), disk[UNIVERSAL]);
  disk[UNIVERSAL] = rec("fk-u-edited");
  assert.equal(read(UNIVERSAL), "");
  assert.equal(read(UNIVERSAL), "");
  disk[GENRE] = rec("fk-g-dropped", "genre", "casual/puzzle/solitaire-mahjong");
  assert.equal(read(GENRE), "");
  assert.deepEqual(
    skips.map((s) => [s.file, /edited/.test(s.reason) ? "edited" : "unlisted"]),
    [
      [UNIVERSAL, "edited"],
      [GENRE, "unlisted"],
    ],
  );
  const none = [];
  const noIndex = authenticRead((rel) => (rel === UNIVERSAL ? files[UNIVERSAL] : ""), {
    onSkip: (s) => none.push(s),
  });
  assert.equal(noIndex(UNIVERSAL), "");
  assert.match(none[0].reason, /no valid/);
});

test("parseStoreIndex refuses a malformed index (no partial trust)", () => {
  assert.equal(parseStoreIndex("not json"), null);
  assert.equal(parseStoreIndex('{"version":2,"files":{}}'), null);
  assert.equal(parseStoreIndex(`{"version":1,"files":{"docs/x.jsonl":"${"a".repeat(64)}"}}`), null);
  assert.equal(parseStoreIndex(`{"version":1,"files":{"${UNIVERSAL}":"short"}}`), null);
  assert.equal(parseStoreIndex(indexText({ [UNIVERSAL]: "x" })).size, 1);
});

function project({ edit = false, unlisted = false } = {}) {
  const root = makeTempDir("fk-store-");
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put(
    ".playdreams/var/state/scope-state.json",
    JSON.stringify({ stage: "gdd", designIntent: { genre: "casual/puzzle/solitaire-mahjong" } }),
  );
  const files = { [UNIVERSAL]: rec("fk-u-one") };
  put(UNIVERSAL, files[UNIVERSAL]);
  put(STORE_INDEX, indexText(files));
  if (edit) put(UNIVERSAL, rec("fk-u-tampered"));
  if (unlisted) put(GENRE, rec("fk-g-planted", "genre", "casual/puzzle/solitaire-mahjong"));
  return root;
}

test("a fixture project: an edited store file is skipped, named once, and the dispatch proceeds", () => {
  const clean = gatherSources("civi", { root: project(), now: "2026-10-23" });
  assert.deepEqual(clean.fieldIds, ["fk-u-one"]);
  assert.deepEqual(clean.fieldSkipped, []);
  const root = project({ edit: true });
  const r = gatherSources("civi", { root, now: "2026-10-23" });
  assert.deepEqual(r.fieldIds, []);
  assert.equal(r.fieldSkipped.length, 1);
  const d = decide(
    { tool_name: "Agent", tool_input: { subagent_type: "civi", prompt: "go" } },
    { root, now: "2026-10-23" },
  );
  assert.equal(d.block, false);
  // The dispatch proceeds unchanged (cd7ca6a3); its block arrives at SubagentStart.
  assert.equal(d.updatedInput, undefined);
  const s = onSubagentStart(
    { session_id: "s-store", agent_type: "civi" },
    { root, today: "2026-10-23" },
  );
  assert.ok(s.additionalContext.includes(BLOCK_OPEN), "the subagent still gets its block");
  assert.doesNotMatch(s.additionalContext, /fk-u-tampered/);
  assert.equal(d.warn, true);
  assert.equal(d.reason.split("\n").length, 1, "one line");
  assert.match(d.reason, /1 store file\(s\) SKIPPED.*civi\/universal\/all\.jsonl \(edited/);
});

test("an unlisted .jsonl on the lookup chain is skipped; the listed file still selects", () => {
  const r = gatherSources("civi", { root: project({ unlisted: true }), now: "2026-10-23" });
  assert.deepEqual(r.fieldIds, ["fk-u-one"]);
  assert.deepEqual(
    r.fieldSkipped.map((s) => s.file),
    [GENRE],
  );
  const store = readStore(project({ unlisted: true }));
  assert.deepEqual(
    store.skipped.map((s) => s.file),
    [GENRE],
  );
  assert.deepEqual(store.missing, []);
});

test("THE SHIPPED STORE: every store file is listed in the index with a matching hash", () => {
  const { files, skipped, missing, index } = readStore(REPO_ROOT);
  assert.ok(index, `${STORE_INDEX} exists and parses`);
  assert.deepEqual(skipped, [], "a store file drifted from the index — regenerate it");
  assert.deepEqual(missing, []);
  assert.ok(files.length > 0);
});
