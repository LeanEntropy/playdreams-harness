// Evidence has four shapes and each is VERIFIED — a path that exists, a gate with notes, a feature
// the ledgers know, an edge in the event ledger, a telemetry row that is there. A claim is refused
// with the accepted shapes listed.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { recordEvent } from "./lesson-events.mjs";
import { EVIDENCE_SHAPES, resolveKnowledgeEvidence, validateEvidence } from "./lesson-evidence.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SCOPE_STATE, TELEMETRY_LOG } from "./paths.mjs";

const NOW = () => "2026-09-03T12:00:00.000Z";
const EDGE = "gate:B_gdd:pending>approved";
const write = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

function project() {
  const root = makeTempDir("pd-lesson-evidence-");
  write(root, "docs/GDD.md", "# GDD\n");
  write(
    root,
    SCOPE_STATE,
    JSON.stringify({
      gates: {
        B_gdd: { status: "approved-with-notes", notes: "loop too long" },
        A_artDirection: { status: "approved" },
      },
      feature: { id: "f-12" },
    }),
  );
  write(
    root,
    TELEMETRY_LOG,
    `${JSON.stringify({ kind: "lesson", ts: NOW(), action: "proposed" })}\n`,
  );
  recordEvent(root, { kind: "gate", name: "B_gdd", from: "pending", to: "approved" }, { now: NOW });
  recordEvent(
    root,
    { kind: "feature", name: "f-7", from: "planned", to: "built", attempt: 0 },
    { now: NOW },
  );
  return root;
}

const refused = (root, item, re) =>
  assert.throws(
    () => validateEvidence(root, [item]),
    (e) => re.test(e.message) && e.message.includes("accepted evidence shapes:"),
    `${item} must be refused (${re})`,
  );

test("<path>:<line> — under the root and existing, or an absolute .jsonl transcript", () => {
  const root = project();
  assert.deepEqual(validateEvidence(root, ["docs/GDD.md:42", " docs/GDD.md:1 "]), [
    "docs/GDD.md:42",
    "docs/GDD.md:1",
  ]);
  refused(root, "docs/missing.md:3", /does not exist under the project root/);
  refused(root, "../outside.md:3", /must stay under the project root/);
  refused(root, "docs/GDD.md:0", /line must be >= 1/);
  const transcript = join(makeTempDir("pd-transcripts-"), "abc.jsonl");
  writeFileSync(transcript, "{}\n");
  assert.deepEqual(validateEvidence(root, [`${transcript}:9`]), [`${transcript}:9`]);
  refused(root, `${transcript}.txt:9`, /absolute path must be a \.jsonl transcript/);
  refused(root, `${join(dirname(transcript), "nope.jsonl")}:9`, /that transcript does not exist/);
});

test("scope-state gate <g> notes — the gate exists and carries notes", () => {
  const root = project();
  assert.deepEqual(validateEvidence(root, ["scope-state gate B_gdd notes"]), [
    "scope-state gate B_gdd notes",
  ]);
  refused(root, "scope-state gate A_artDirection notes", /has no stamped notes/);
  refused(root, "scope-state gate Z_nope notes", /not in the scope-state ledger/);
});

test("feature <id> — the current feature or one the event ledger recorded", () => {
  const root = project();
  assert.equal(validateEvidence(root, ["feature f-12"]).length, 1, "the current feature");
  assert.equal(validateEvidence(root, ["feature f-7"]).length, 1, "a ledger feature");
  refused(root, "feature f-99", /neither the current feature nor in the event ledger/);
});

test("an edge id — present in the lesson-events ledger", () => {
  const root = project();
  assert.deepEqual(validateEvidence(root, [EDGE, "feature:f-7:planned>built#0"]), [
    EDGE,
    "feature:f-7:planned>built#0",
  ]);
  refused(root, "gate:C_readiness:pending>approved", /not in the lesson-events ledger/);
});

test("telemetry:<kind>:<ts> — one row of that kind at that timestamp", () => {
  const root = project();
  assert.equal(validateEvidence(root, [`telemetry:lesson:${NOW()}`]).length, 1);
  refused(root, "telemetry:lesson:2026-01-01T00:00:00.000Z", /no telemetry row of kind "lesson"/);
  refused(root, `telemetry:mcp:${NOW()}`, /no telemetry row of kind "mcp"/);
});

test("anything else is refused with the shapes listed; an empty list is refused too", () => {
  const root = project();
  // `transcript:s1:9` is path-shaped ("transcript:s1", line 9) — refused because no such file exists.
  refused(root, "transcript:s1:9", /transcript:s1 does not exist under the project root/);
  refused(root, "I remember it happening", /matches none of the accepted shapes/);
  refused(
    root,
    "fastlane/metadata/en-US/short_description.txt",
    /matches none of the accepted shapes/,
  );
  assert.throws(() => validateEvidence(root, []), /--evidence is required \(at least one\)/);
  assert.throws(() => validateEvidence(root, ["   "]), /--evidence is required/);
  assert.equal(EVIDENCE_SHAPES.length, 7);
  // The first bad item is named, even when a good one precedes it.
  assert.throws(() => validateEvidence(root, ["docs/GDD.md:1", "nope"]), /"nope" refused/);
});

// C2 — what projects already write: design-log entries and markdown headings (a log's dated heading,
// a staged doc's section), verified to exist; a nomination carries only the relative ref + a hash.
function logs(root) {
  write(
    root,
    ".playdreams/var/civi/design-log.md",
    "# Design Log\n\n## 14. Lesson — 2026-08-01\n\n> Keep loops short.\n\n## 15 — Pacing\n\n> b\n",
  );
  write(
    root,
    ".playdreams/var/dani/growth-log.md",
    "# Growth Log\n\n## 2026-09-02 — Icon test\n\nx\n",
  );
  write(
    root,
    "docs/staged.md",
    "# STAGED FOR THE HARNESS\n\n## Particle damping\n\nA\n\n## Particle damping\n\nB\n",
  );
}

test("DL-<n> and <path>#<heading> verify against what is on disk", () => {
  const root = project();
  logs(root);
  assert.deepEqual(validateEvidence(root, ["DL-014", "DL-15"]), ["DL-014", "DL-15"]);
  assert.deepEqual(validateEvidence(root, [".playdreams/var/dani/growth-log.md#2026-09-02"]), [
    ".playdreams/var/dani/growth-log.md#2026-09-02",
  ]);
  refused(root, "DL-99", /no design-log entry numbered 99/);
  refused(root, "docs/GDD.md#Nope", /no heading "Nope" in docs\/GDD\.md/);
  refused(root, "docs/staged.md#Particle damping", /matches 2 headings/);
  refused(root, "docs/missing.md#X", /docs\/missing\.md does not exist/);
});

test("resolveKnowledgeEvidence: a typed fact (ref + hash), never the text; transcripts refused", () => {
  const root = project();
  logs(root);
  const dl = resolveKnowledgeEvidence(root, "DL-14", { outcome: "measured" });
  assert.deepEqual(Object.keys(dl).sort(), ["hash", "outcome", "ref", "type"]);
  assert.deepEqual(
    [dl.type, dl.outcome, dl.ref],
    ["project-log", "measured", ".playdreams/var/civi/design-log.md#DL-14"],
  );
  assert.match(dl.hash, /^[0-9a-f]{16}$/);
  const line = resolveKnowledgeEvidence(root, "docs/GDD.md:1");
  assert.deepEqual([line.type, line.ref], ["project-doc", "docs/GDD.md:1"]);
  const growth = resolveKnowledgeEvidence(root, ".playdreams/var/dani/growth-log.md#2026-09-02");
  assert.equal(
    growth.ref,
    ".playdreams/var/dani/growth-log.md#2026-09-02",
    "the ASKED anchor, not the full title",
  );
  const shapes = /accepted nomination evidence: DL-<n>/;
  for (const [item, re] of [
    ["DL-99", /no design-log entry numbered 99/],
    ["docs/GDD.md:9", /has no line 9/],
    ["C:/Users/me/.claude/projects/x/s.jsonl:3", /transcript or log stream/],
    ["scope-state gate B_gdd notes", /matches none/],
  ])
    assert.throws(
      () => resolveKnowledgeEvidence(root, item),
      (e) => re.test(e.message) && shapes.test(e.message),
      item,
    );
});
