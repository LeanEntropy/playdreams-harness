// Wave R5: replay prefers the shared record (never both copies), drops withdrawn/retired/moved
// entries, carries the move note for a not-general rejection in the owning agent's block only, and
// never edits the log file. No map: the block is byte-identical to the plain projection.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fieldKnowledgeFor } from "../field-knowledge.mjs";
import { gatherSources, projectAgentMemory, verifyReplayBlock } from "../memory-replay.mjs";
import { ART_LOG, GAME_MEMORY, SCOPE_STATE } from "../paths.mjs";
import { ART, put } from "./agent-lesson.fixtures.test.mjs";
import { EDITED, jenProject, lesson, record, ship } from "./knowledge-return.fixtures.test.mjs";
import { IN_KB, SHARED_MAP as RETURN_MAP, reconcileShared } from "./knowledge-return.mjs";
import { moveNote, REPLACED, SHARED_MAP } from "./replay-shared.mjs";

const NOW = "2026-10-26T12:00:00.000Z";
const ID = "fk-jen-limited-palette-readable";
const block = (root, agent = "jen") => gatherSources(agent, { root, now: NOW }).block;
const logText = (root) => readFileSync(join(root, ART_LOG), "utf8");
const count = (s, sub) => s.split(sub).length - 1;
const refuse = (category) => (root, c) =>
  ship(root, [], [{ fingerprint: c.fingerprint, category }]);
const lineage = (c, over = {}) => record(c, { fromFingerprints: [c.fingerprint], ...over });

/** A project whose one Jen lesson is reconciled against `setup`'s release. */
async function decided(setup) {
  const root = await jenProject();
  const c = lesson(root);
  setup(root, c);
  reconcileShared(root);
  return { root, c, log: logText(root) };
}

test("the map path and the replaced states mirror knowledge-return.mjs", () => {
  assert.equal(SHARED_MAP, RETURN_MAP);
  assert.deepEqual(REPLACED, IN_KB);
});

test("admitted / admitted-edited and selected: the owner's wording once, the local entry gone", async () => {
  for (const [over, wording] of [
    [{}, ART],
    [{ claim: EDITED }, EDITED],
  ]) {
    const { root, c, log } = await decided((r, x) => ship(r, [lineage(x, over)]));
    const b = block(root);
    assert.equal(count(b, `[${ID} ·`), 1, "the record renders once");
    assert.equal(count(b, c.id), 0, "no local entry");
    assert.equal(count(b, wording.slice(0, 40)), 1, "the owner's wording once");
    if (wording !== ART) assert.equal(count(b, ART.slice(0, 40)), 0, "no local wording");
    assert.ok(
      b.indexOf(`[${ID} ·`) < b.indexOf("[fk-jen-placeholder") ||
        !b.includes("[fk-jen-placeholder"),
    );
    assert.equal(logText(root), log, "the log file is never edited");
    assert.ok(
      verifyReplayBlock(`x\n${b}\n`, { agent: "jen", root, now: NOW }),
      "the gate verifies",
    );
  }
});

test("a record filtered out by stage, a sent lesson, an already-covered one: the entry stays", async () => {
  const filtered = await decided((r, x) => {
    put(r, SCOPE_STATE, JSON.stringify({ stage: "gdd" }));
    ship(r, [lineage(x, { applyWhen: { stages: ["implementation"], tags: [] } })]);
  });
  assert.ok(count(block(filtered.root), filtered.c.id) > 0);
  assert.equal(count(block(filtered.root), `[${ID} ·`), 0);
  const covered = await decided(refuse("already-covered"));
  assert.ok(count(block(covered.root), covered.c.id) > 0);
  assert.ok(!block(covered.root).includes("not taken into the shared KB"));
  const pending = await decided(() => {});
  assert.ok(count(block(pending.root), pending.c.id) > 0);
});

test("withdrawn, retired and moved entries leave replay; the log file is unchanged", async () => {
  for (const setup of [
    refuse("wrong"),
    refuse("unsafe"),
    (r, x) => ship(r, [lineage(x, { status: "retired" })]),
    (r, x) => {
      refuse("not-general")(r, x);
      put(
        r,
        ".playdreams/var/lessons/marks.jsonl",
        `${JSON.stringify({ mark: "moved", id: x.id })}\n`,
      );
    },
  ]) {
    const { root, c, log } = await decided(setup);
    const b = block(root);
    assert.equal(count(b, c.id), 0);
    assert.equal(count(b, ART.slice(0, 40)), 0);
    assert.ok(!b.includes("not taken into the shared KB"), "no note");
    assert.equal(logText(root), log);
  }
});

test("not-general: the entry stays with the move note, in the owning agent's block only", async () => {
  const { root, c, log } = await decided(refuse("not-general"));
  const b = block(root);
  assert.equal(count(b, ART.slice(0, 40)), 1);
  assert.ok(b.includes(moveNote(c.id).slice(0, 60)));
  assert.match(b, new RegExp(`not general\\).*moved: ${c.id}`));
  assert.ok(!block(root, "civi").includes("not taken into the shared KB"));
  assert.equal(logText(root), log);
});

test("a replacing record still renders under the maximum log and pinned inputs", async () => {
  const { root, c } = await decided((r, x) => ship(r, [lineage(x, { claim: EDITED })]));
  const filler = Array.from(
    { length: 40 },
    (_, i) => `## Note ${i} (art-${i})\n\n> Note ${i}: silhouettes must read at every size.\n`,
  ).join("\n");
  put(root, ART_LOG, `${logText(root)}\n${filler}`);
  const pinned = Array.from({ length: 60 }, (_, i) => `- pinned fact number ${i}.\n`).join("");
  put(root, GAME_MEMORY, `# Memory\n${pinned}`);
  const b = block(root);
  assert.ok(b.includes("[art-39 ·") && b.includes("pinned fact number"), "log and pinned are full");
  assert.ok(b.length <= 4000, "under the ceiling");
  assert.equal(count(b, `[${ID} ·`), 1, "the owner's wording still renders");
  assert.equal(count(b, c.id), 0);
});

test("never both copies, in any state", async () => {
  const setups = [
    () => {},
    (r, x) => ship(r, [lineage(x)]),
    (r, x) => ship(r, [lineage(x, { claim: EDITED })]),
    (r, x) => ship(r, [record(x, { fromFingerprints: ["0123456789abcdef", x.fingerprint] })]),
    (r, x) => ship(r, [lineage(x, { status: "retired" })]),
    refuse("not-general"),
    refuse("already-covered"),
    refuse("wrong"),
  ];
  for (const setup of setups) {
    const { root, c } = await decided(setup);
    const b = block(root);
    assert.ok(!(b.includes(c.id) && b.includes(`[${ID} ·`)), `both copies for ${c.shared?.state}`);
  }
});

test("no map: the block is byte-identical to the plain projection", async () => {
  const root = await jenProject();
  const read = (rel) => {
    try {
      return readFileSync(join(root, rel), "utf8");
    } catch {
      return "";
    }
  };
  const plain = projectAgentMemory({
    agent: "jen",
    logContent: read(ART_LOG),
    memoryContent: read(GAME_MEMORY),
    now: NOW,
    field: fieldKnowledgeFor("jen", { read }),
  }).block;
  assert.equal(block(root), plain);
});
