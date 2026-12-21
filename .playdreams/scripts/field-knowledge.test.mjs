import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { PART_CLASS } from "../hooks/banner-fit.mjs";
import { composeBanner, gather } from "../hooks/session-banner.mjs";
import {
  exportedFingerprints,
  FIELD_CEILING,
  FIELD_HEADER,
  fieldKnowledgeFor,
  KNOWLEDGE_EXPORTED,
  KNOWLEDGE_OUTBOX,
  lookupChain,
  NOMINATION_KIND,
  nominationBannerLine,
  pendingNominations,
  renderFieldKnowledge,
  selectFieldKnowledge,
} from "./field-knowledge.mjs";
import { fingerprintOf } from "./lib/field-knowledge-record.mjs";
import { indexText, STORE_INDEX } from "./lib/field-knowledge-store.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { gatherSources } from "./memory-replay.mjs";

// A fully VALID record (selection validates every row): evidence, owner approval, real fingerprint.
const rec = (id, scope, genre, extra = {}) =>
  withFingerprint({
    id,
    agent: "civi",
    scope,
    genre,
    engine: "any",
    kind: "rule",
    claim: `Record ${id} holds on every project in its scope.`,
    applyWhen: { stages: [], tags: [] },
    evidence: [{ type: "lesson", ref: "docs/x.md", hash: "abcdef1", outcome: "accepted" }],
    status: "approved",
    approvedBy: "owner",
    approvedVia: "kb-review:harness-dev/knowledge/reviews/2026-10-23-seed.kbids#L4",
    rev: 1,
    history: [],
    supersedes: null,
    ...(extra.status === "nominated"
      ? { approvedBy: null, approvedVia: null, rev: undefined, history: undefined }
      : {}),
    ...extra,
  });
const withFingerprint = (r) => {
  const out = { ...r, fingerprint: fingerprintOf(r) };
  for (const k of ["rev", "history"]) if (out[k] === undefined) delete out[k];
  return out;
};
const envelope = (record) =>
  JSON.stringify({ kind: NOMINATION_KIND, record, meta: { nominatedOn: "2026-10-23" } });
const MAHJONG = "casual/puzzle/solitaire-mahjong";
// One in-memory store: genre (mahjong), family (casual/puzzle, casual), universal.
const STORE = {
  "civi/genre/casual/puzzle/solitaire-mahjong": [rec("fk-g-mahjong", "genre", MAHJONG)],
  "civi/family/casual/puzzle": [rec("fk-f-puzzle", "family", "casual/puzzle")],
  "civi/family/casual": [rec("fk-f-casual", "family", "casual")],
  "civi/universal/all": [
    rec("fk-u-one", "universal", null),
    rec("fk-u-godot", "universal", null, { engine: "godot" }),
    rec("fk-u-impl", "universal", null, { applyWhen: { stages: ["implementation"], tags: [] } }),
    rec("fk-u-nominated", "universal", null, { status: "nominated" }),
    rec("fk-u-jen", "universal", null, { agent: "jen" }),
  ],
};
const read = (rel) => {
  const key = rel.replace(/^\.playdreams\/knowledge\//, "").replace(/\.jsonl$/, "");
  return (STORE[key] ?? []).map((r) => JSON.stringify(r)).join("\n");
};
const ids = (o) => selectFieldKnowledge({ agent: "civi", read, ...o }).map((r) => r.id);

test("lookup chain: genre, then every family prefix, then universal", () => {
  assert.deepEqual(
    lookupChain(MAHJONG).map((l) => `${l.scope}:${l.genre}`),
    [
      `genre:${MAHJONG}`,
      `family:${MAHJONG}`,
      "family:casual/puzzle",
      "family:casual",
      "universal:null",
    ],
  );
});

test("a mahjong project gets genre, family, then universal records — in that order", () => {
  assert.deepEqual(ids({ genre: MAHJONG, stage: "gdd" }), [
    "fk-g-mahjong",
    "fk-f-puzzle",
    "fk-f-casual",
    "fk-u-one",
  ]);
});

test("a sudoku project (another casual/puzzle genre) gets family and universal only", () => {
  assert.deepEqual(ids({ genre: "casual/puzzle/other-puzzle", stage: "gdd" }), [
    "fk-f-puzzle",
    "fk-f-casual",
    "fk-u-one",
  ]);
});

test("applyWhen.stages filters by the current stage; an unknown stage filters nothing", () => {
  assert.ok(!ids({ genre: MAHJONG, stage: "gdd" }).includes("fk-u-impl"));
  assert.ok(ids({ genre: MAHJONG, stage: "implementation" }).includes("fk-u-impl"));
  assert.ok(ids({ genre: MAHJONG, stage: null }).includes("fk-u-impl"));
});

test("applyWhen.tags is display-only: selection ignores it", () => {
  const sup = { ...STORE };
  STORE["civi/universal/all"] = [
    rec("fk-u-tagged", "universal", null, { applyWhen: { stages: [], tags: ["particles"] } }),
    rec("fk-u-plain", "universal", null),
  ];
  try {
    assert.deepEqual(ids({ genre: null, stage: "gdd" }), ["fk-u-tagged", "fk-u-plain"]);
  } finally {
    Object.assign(STORE, sup);
  }
});

test("engine, status and agent filter; a superseded record drops out", () => {
  assert.ok(!ids({ genre: MAHJONG }).includes("fk-u-godot"));
  assert.ok(ids({ genre: MAHJONG, engine: "godot" }).includes("fk-u-godot"));
  for (const gone of ["fk-u-nominated", "fk-u-jen"])
    assert.ok(!ids({ genre: MAHJONG }).includes(gone));
  const sup = { ...STORE };
  STORE["civi/family/casual"] = [
    rec("fk-f-casual2", "family", "casual", { supersedes: "fk-f-puzzle" }),
  ];
  try {
    assert.deepEqual(ids({ genre: MAHJONG, stage: "gdd" }).slice(0, 2), [
      "fk-g-mahjong",
      "fk-f-casual2",
    ]);
  } finally {
    Object.assign(STORE, sup);
  }
});

test("a missing or malformed genre degrades to universal-only, never an error", () => {
  for (const genre of ["", null, undefined, "../../etc", "Casual Puzzle!"])
    assert.deepEqual(ids({ genre, stage: "gdd" }), ["fk-u-one"], String(genre));
  const junk = fieldKnowledgeFor("civi", { read: () => "{not json" });
  assert.deepEqual([junk.selected, junk.excluded], [[], []]);
  // Every store file on the chain reads as junk with no valid index: skipped, each named once.
  assert.deepEqual(
    junk.skipped.map((s) => s.reason),
    ["no valid .playdreams/knowledge/index.json"],
  );
});

test("the section ceiling holds: whole records only, never over the ceiling", () => {
  const all = selectFieldKnowledge({ agent: "civi", read, genre: MAHJONG, stage: "gdd" });
  const full = renderFieldKnowledge(all);
  assert.ok(full.text.startsWith(FIELD_HEADER));
  assert.ok(full.text.length <= FIELD_CEILING);
  for (const ceiling of [0, 40, 120, 200, full.text.length - 1, full.text.length]) {
    const r = renderFieldKnowledge(all, ceiling);
    assert.ok(r.text.length <= ceiling, `ceiling ${ceiling}: ${r.text.length}`);
    for (const id of r.ids)
      assert.match(r.text, new RegExp(`\\[${id} · [^\\]]+\\]\\n> claim: "Record ${id} holds`));
  }
  assert.equal(renderFieldKnowledge(all, full.text.length).ids.length, all.length);
  assert.deepEqual(renderFieldKnowledge([]), { text: "", ids: [] });
});

// A real on-disk project root: ledger with genre + stage, the store files, no persona log.
function projectRoot({ genre = MAHJONG, stage = "gdd", nominated = 0 } = {}) {
  const root = makeTempDir("field-knowledge-");
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put(
    ".playdreams/var/state/scope-state.json",
    JSON.stringify({ stage, designIntent: genre ? { genre } : {} }),
  );
  const files = {};
  for (const [k, list] of Object.entries(STORE))
    files[`.playdreams/knowledge/${k}.jsonl`] =
      `${list.map((r) => JSON.stringify(r)).join("\n")}\n`;
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  put(STORE_INDEX, indexText(files));
  const noms = Array.from({ length: nominated }, (_, i) =>
    envelope(rec(`fk-n-${i}-pending`, "universal", null, { agent: "dani", status: "nominated" })),
  );
  if (nominated) put(KNOWLEDGE_OUTBOX, `${noms.join("\n")}\n`);
  return root;
}

test("memory-replay carries the selected records, in order, inside the agent block", () => {
  const { block, fieldIds } = gatherSources("civi", { root: projectRoot(), now: "2026-10-23" });
  assert.deepEqual(fieldIds, ["fk-g-mahjong", "fk-f-puzzle", "fk-f-casual", "fk-u-one"]);
  const at = (id) => block.indexOf(`[${id} ·`);
  assert.ok(at("fk-g-mahjong") > block.indexOf(FIELD_HEADER));
  assert.ok(at("fk-g-mahjong") < at("fk-f-puzzle") && at("fk-f-casual") < at("fk-u-one"));
  assert.ok(block.trimEnd().endsWith("=== END AGENT MEMORY ==="));
  // No genre: universal only, still no error.
  const bare = gatherSources("civi", { root: projectRoot({ genre: null }), now: "2026-10-23" });
  assert.deepEqual(bare.fieldIds, ["fk-u-one"]);
});

test("nominations: counted from the project OUTBOX, never the store; 0 -> no line", () => {
  const two = projectRoot({ nominated: 2 });
  // The store fixture's own `nominated` civi row is NOT a pending nomination: only the outbox counts.
  assert.equal(pendingNominations(two).length, 2);
  assert.equal(pendingNominations(projectRoot()).length, 0);
  const none = makeTempDir("field-knowledge-none-");
  assert.equal(nominationBannerLine(none), null);
  const onlyTwo = makeTempDir("field-knowledge-two-");
  mkdirSync(dirname(join(onlyTwo, KNOWLEDGE_OUTBOX)), { recursive: true });
  writeFileSync(
    join(onlyTwo, KNOWLEDGE_OUTBOX),
    [
      ...[1, 2].map((i) =>
        envelope(rec(`fk-n-${i}-x`, "universal", null, { status: "nominated" })),
      ),
      "not json",
      JSON.stringify({ kind: "something-else", record: { status: "nominated" } }),
    ].join("\n"),
  );
  assert.match(
    nominationBannerLine(onlyTwo),
    /^\[knowledge\] 2 field-knowledge nominations not yet exported/,
  );
  // The banner shows it (offer class, so it collapses into [offers] under budget pressure).
  const parts = gather(onlyTwo, new Date("2026-10-23T00:00:00Z"));
  assert.match(parts.fieldKnowledge, /2 field-knowledge nominations/);
  assert.match(composeBanner(parts), /\[knowledge\] 2 field-knowledge/);
  assert.equal(PART_CLASS.fieldKnowledge, "offer");
  assert.equal(gather(none, new Date("2026-10-23T00:00:00Z")).fieldKnowledge, undefined);
});

test("C5: the banner counts only UNEXPORTED nominations; all exported -> no line", () => {
  const root = makeTempDir("field-knowledge-exported-");
  const recs = [1, 2].map((i) => rec(`fk-n-${i}-y`, "universal", null, { status: "nominated" }));
  mkdirSync(dirname(join(root, KNOWLEDGE_OUTBOX)), { recursive: true });
  writeFileSync(join(root, KNOWLEDGE_OUTBOX), `${recs.map(envelope).join("\n")}\n`);
  assert.match(nominationBannerLine(root), /^\[knowledge\] 2 field-knowledge nominations/);
  const mark = (list) =>
    writeFileSync(
      join(root, KNOWLEDGE_EXPORTED),
      list
        .map((r) => `${JSON.stringify({ fingerprint: r.fingerprint, exportedOn: "2026-10-24" })}\n`)
        .join(""),
    );
  mark(recs.slice(0, 1));
  assert.match(nominationBannerLine(root), /^\[knowledge\] 1 field-knowledge nomination not yet/);
  assert.equal(exportedFingerprints(root).size, 1);
  mark(recs);
  assert.equal(nominationBannerLine(root), null);
  assert.equal(pendingNominations(root).length, 2, "the outbox keeps every envelope");
});

test("6.8: a finding renders [sourced] or [sourced, stale]; design is evergreen; a lesson is unchanged", () => {
  const base = {
    id: "fk-dani-finding-0123456789",
    scope: "universal",
    genre: null,
    kind: "finding",
    claim: "Store listing video under 30 s converts better for casual mobile titles.",
  };
  const at = (r, now) => renderFieldKnowledge([r], undefined, { now }).text.split("\n")[2];
  const market = { ...base, reviewBy: "2026-09-01" };
  assert.match(at(market, "2026-10-26T00:00:00Z"), /· finding\] \[sourced, stale\]$/);
  assert.match(at(market, "2026-08-01T00:00:00Z"), /· finding\] \[sourced\]$/);
  for (const now of ["2026-01-01T00:00:00Z", "2099-01-01T00:00:00Z"])
    assert.match(at({ ...base, reviewBy: null }, now), /· finding\] \[sourced\]$/);
  const lesson = { ...base, id: "fk-dani-rule-0123456789", kind: "rule" };
  assert.equal(
    renderFieldKnowledge([lesson], undefined, { now: "2099-01-01" }).text,
    renderFieldKnowledge([lesson]).text,
  );
  assert.match(
    renderFieldKnowledge([lesson]).text,
    /\[fk-dani-rule-0123456789 · universal · rule\]\n/,
  );
});
