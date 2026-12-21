// The approvedVia grammar, the rev/history rule, and the `.kbids` line shape (Wave A3). The review
// loop (harness-dev/scripts/kb-*.mjs) builds on these exact functions, so their contract is pinned.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatApprovedVia,
  isReviewFile,
  lineAuthorizes,
  parseApprovedVia,
  parseKbidsLine,
  provenanceErrors,
  VERBS,
} from "./field-knowledge-provenance.mjs";
import { recordErrors } from "./field-knowledge-record.mjs";

const SEED = "harness-dev/knowledge/reviews/2026-10-23-seed.kbids";
const DAY = "harness-dev/knowledge/reviews/2026-11-02.kbids";
const FP = "0123456789abcdef";
const decided = (over = {}) => ({
  id: "fk-civi-x-y",
  status: "approved",
  approvedBy: "owner",
  approvedVia: `kb-review:${SEED}#L4`,
  rev: 1,
  history: [],
  fingerprint: FP,
  supersedes: null,
  ...over,
});

test("approvedVia: format and parse round-trip; only review-line pointers are accepted", () => {
  // Writers emit the short form (no maintainer path in a shipped record); both forms parse alike.
  assert.equal(formatApprovedVia(SEED, 4), "kb-review:2026-10-23-seed.kbids#L4");
  assert.equal(formatApprovedVia("2026-10-23-seed.kbids", 4), "kb-review:2026-10-23-seed.kbids#L4");
  assert.deepEqual(parseApprovedVia(`kb-review:${DAY}#L12`), { file: DAY, line: 12 });
  assert.deepEqual(parseApprovedVia("kb-review:2026-11-02.kbids#L12"), { file: DAY, line: 12 });
  assert.throws(() => formatApprovedVia("elsewhere/2026-10-23-seed.kbids", 4));
  for (const bad of [
    "field-lessons approval 2026-10-23",
    "test fixture",
    `kb-review:${SEED}`,
    `kb-review:${SEED}#L0`,
    `kb-review:${SEED}#4`,
    "kb-review:harness-dev/knowledge/reviews/../x.kbids#L1",
    "kb-review:harness-dev/knowledge/reviews/2026-10-23.ids#L1",
    "kb-review:/abs/harness-dev/knowledge/reviews/2026-10-23.kbids#L1",
    "kb-review:harness-dev/knowledge/reviews/2026-10-23-Seed.kbids#L1",
    null,
  ])
    assert.equal(parseApprovedVia(bad), null, String(bad));
  assert.throws(() => formatApprovedVia("docs/x.kbids", 1), /not a review-line pointer/);
  assert.throws(() => formatApprovedVia(SEED, 0));
  assert.equal(isReviewFile(SEED), true);
  assert.equal(isReviewFile("harness-dev/knowledge/edits/x.json"), false);
});

test("decided records need the owner, a pointer, rev >= 1 and history of rev - 1", () => {
  assert.deepEqual(provenanceErrors(decided()), []);
  assert.deepEqual(provenanceErrors(decided({ status: "retired" })), []);
  const v2 = decided({ rev: 2, history: [{ rev: 1, approvedVia: `kb-review:${SEED}#L5` }] });
  assert.deepEqual(provenanceErrors(v2), []);
  const cases = [
    [{ approvedVia: "field-lessons approval 2026-10-23" }, /owner-approved/],
    [{ approvedBy: "civi" }, /owner-approved/],
    [{ status: "retired", approvedBy: null }, /owner-approved/],
    [{ rev: 0 }, /rev must be/],
    [{ rev: "1" }, /rev must be/],
    [{ history: undefined }, /history must be an array/],
    [{ rev: 2, history: [] }, /rev - 1 = 1/],
    [{ rev: 2, history: [{ rev: 2, approvedVia: `kb-review:${SEED}#L5` }] }, /history\[0\]/],
    [{ rev: 2, history: [{ rev: 1, approvedVia: "old words" }] }, /history\[0\]/],
    [{ rev: 2, history: [{ rev: 1, approvedVia: `kb-review:${SEED}#L5`, x: 1 }] }, /history\[0\]/],
  ];
  for (const [over, re] of cases)
    assert.match(provenanceErrors(decided(over)).join(" | "), re, JSON.stringify(over));
});

test("a nominated record carries no approval, rev or history", () => {
  const nom = { status: "nominated", approvedBy: null, approvedVia: null };
  assert.deepEqual(provenanceErrors(nom), []);
  assert.match(provenanceErrors({ ...nom, rev: 1 }).join(" "), /no rev\/history/);
  assert.match(provenanceErrors({ ...nom, approvedBy: "owner" }).join(" "), /not approved yet/);
});

test("the record core runs provenance: an old-style approvedVia fails validation", () => {
  const errs = recordErrors({ ...decided(), approvedVia: "field-lessons approval 2026-10-23" });
  assert.match(errs.join(" | "), /owner-approved/);
});

test(".kbids lines: every verb parses; comments and blanks carry no verdict", () => {
  assert.equal(parseKbidsLine(""), null);
  assert.equal(parseKbidsLine("   "), null);
  assert.equal(parseKbidsLine("# a comment adopt"), null);
  const ok = {
    adopt: `${FP} adopt ack=near,chain prose=followup note owner: yes, generalizes`,
    adapt: `${FP} adapt edit=harness-dev/knowledge/edits/${FP}.json prose=none`,
    narrow: `${FP} narrow scope=genre genre=casual/puzzle engine=godot stages=gdd,implementation`,
    supersede: `${FP} supersede fk-civi-old-claim prose=followup`,
    "merge-into": `${FP} merge-into fk-civi-old-claim`,
    refuse: `${FP} refuse reason=project-specific note only this game`,
    defer: `${FP} defer until=support:3`,
    retire: "fk-civi-old-claim retire reason=contradicted note measured wrong",
    confirm: "fk-civi-old-claim confirm proof=feature-done",
    recheck: "fk-dani-old-finding recheck refetched=2026-11-01 class=market",
  };
  assert.deepEqual(Object.keys(ok).sort(), [...VERBS].sort());
  for (const [verb, text] of Object.entries(ok)) {
    const p = parseKbidsLine(text);
    assert.equal(p.error, undefined, `${verb}: ${p.error}`);
    assert.equal(p.verb, verb);
  }
  const a = parseKbidsLine(ok.adopt);
  assert.deepEqual(a.opts, { ack: "near,chain", prose: "followup" });
  assert.equal(a.note, "owner: yes, generalizes");
  assert.deepEqual(parseKbidsLine(ok.supersede).args, ["fk-civi-old-claim"]);
  assert.deepEqual(parseKbidsLine(`${FP} adopt refetched=2026-10-25`).opts, {
    refetched: "2026-10-25",
  });
});

test(".kbids lines: malformed shapes are refused with a reason", () => {
  const bad = [
    [`${FP} recheck refetched=2026-11-01 class=market`, /record id/],
    ["fk-dani-old-finding recheck refetched=2026-11-01", /needs class=/],
    ["fk-dani-old-finding recheck class=market", /needs refetched=/],
    ["fk-dani-old-finding recheck refetched=2026-11-01 class=design", /market or engine/],
    ["fk-dani-old-finding recheck refetched=Nov class=market", /must be a date/],
    [`${FP} approve`, /unknown verb/],
    ["fk-civi-x-y adopt", /16-hex/],
    [`${FP} retire reason=contradicted`, /record id/],
    [`${FP} adopt extra`, /no positional/],
    [`${FP} supersede`, /exactly one/],
    [`${FP} supersede not-an-id`, /record id/],
    [`${FP} adopt reason=x`, /takes no reason=/],
    [`${FP} adopt ack=near ack=chain`, /twice/],
    [`${FP} adopt ack=`, /needs a value/],
    [`${FP} adapt prose=none`, /needs edit=/],
    [`${FP} refuse`, /needs reason=/],
    [`${FP} refuse reason=meh`, /one of/],
    ["fk-civi-x-y retire reason=Bad_Code", /kebab/],
    [`${FP} confirm proof=feature-done`, /record id/],
    ["fk-civi-x-y confirm", /needs proof=/],
    [`${FP} adopt refetched=soon`, /must be a date/],
    [`${FP} refuse reason=unsafe refetched=2026-10-25`, /takes no refetched=/],
  ];
  for (const [text, re] of bad) assert.match(parseKbidsLine(text).error ?? "", re, text);
});

test("lineAuthorizes: the verb must permit the status and the key must name the record", () => {
  const P = (t) => parseKbidsLine(t);
  const r = decided();
  assert.equal(lineAuthorizes(P(`${FP} adopt`), r), null);
  assert.match(lineAuthorizes(P("fedcba9876543210 adopt"), r), /not this record's fingerprint/);
  assert.match(lineAuthorizes(P(`${FP} refuse reason=unsafe`), r), /does not permit/);
  assert.match(lineAuthorizes(P(`${FP} defer`), r), /does not permit/);
  assert.match(lineAuthorizes(P("fk-civi-x-y retire reason=old"), r), /does not permit/);
  // supersede: the new record is keyed by fingerprint and must name the superseded id.
  const sup = decided({ supersedes: "fk-civi-old-claim" });
  assert.equal(lineAuthorizes(P(`${FP} supersede fk-civi-old-claim`), sup), null);
  assert.match(lineAuthorizes(P(`${FP} supersede fk-civi-other-one`), sup), /supersedes/);
  // merge-into keeps the old record approved; the line names it as the target.
  assert.equal(lineAuthorizes(P(`fedcba9876543210 merge-into fk-civi-x-y`), r), null);
  // retired: by its own retire line, or as the target of a supersede line.
  const old = decided({ id: "fk-civi-old-claim", status: "retired" });
  assert.equal(lineAuthorizes(P("fk-civi-old-claim retire reason=contradicted"), old), null);
  assert.equal(lineAuthorizes(P(`${FP} supersede fk-civi-old-claim`), old), null);
  assert.match(lineAuthorizes(P(`${FP} adopt`), old), /does not permit status retired/);
  // adapt/narrow: the key is the SOURCE nomination's fingerprint; only the ledger links it.
  const via = { file: DAY, line: 3 };
  const narrowed = decided({ fingerprint: "1111111111111111" });
  const line = P(`${FP} narrow scope=genre genre=casual/puzzle`);
  assert.match(lineAuthorizes(line, narrowed, { via }), /no processed-ledger row/);
  const row = { fingerprint: FP, verb: "narrow", recordId: r.id, review: DAY, line: 3 };
  assert.equal(lineAuthorizes(line, narrowed, { via, ledger: [row] }), null);
  assert.match(
    lineAuthorizes(line, narrowed, { via: { file: DAY, line: 4 }, ledger: [row] }),
    /no processed-ledger row/,
  );
  assert.match(lineAuthorizes(P("nonsense"), r), /not a verdict line/);
  // confirm: keyed by the approved record's own id (a received proof upgrade, applied by the owner).
  assert.equal(lineAuthorizes(P(`${r.id} confirm proof=feature-done`), r), null);
  assert.match(lineAuthorizes(P("fk-civi-other-one confirm proof=feature-done"), r), /names/);
  assert.match(lineAuthorizes(P(`${r.id} confirm proof=feature-done`), old), /does not permit/);
});
