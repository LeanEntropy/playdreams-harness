// A6 — the updater keeps a project's store equal to the release: listed files are overwritten with the
// shipped bytes, and every unlisted `.jsonl` (planted locally, or removed upstream) moves to a dated
// quarantine. A store edit made AFTER the update is then skipped at selection (A2).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { install } from "../install-into.mjs";
import { gatherSources } from "../memory-replay.mjs";
import { fingerprintOf } from "./field-knowledge-record.mjs";
import { indexText, STORE_INDEX } from "./field-knowledge-store.mjs";
import { QUARANTINE_DIR, quarantineUnlistedKnowledge } from "./knowledge-quarantine.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const UNI = ".playdreams/knowledge/civi/universal/all.jsonl";
const FAM = ".playdreams/knowledge/civi/family/casual/puzzle.jsonl";
const OLD = ".playdreams/knowledge/jen/family/casual/old-genre.jsonl";
const PLANTED = ".playdreams/knowledge/civi/genre/casual/puzzle/solitaire-mahjong.jsonl";
const TODAY = "2026-10-23";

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

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** A release (source) shipping UNI + FAM + the index, and a project (target) on an older store. */
function setup() {
  const src = makeTempDir("kq-src-");
  const store = {
    [UNI]: rec("fk-u-shipped"),
    [FAM]: rec("fk-f-shipped", "family", "casual/puzzle"),
  };
  for (const [rel, text] of Object.entries(store)) put(src, rel, text);
  put(src, STORE_INDEX, indexText(store));
  put(
    src,
    ".playdreams/template-manifest.json",
    JSON.stringify({ managed: { files: [...Object.keys(store), STORE_INDEX], directories: [] } }),
  );
  const dst = makeTempDir("kq-dst-");
  put(dst, UNI, rec("fk-u-locally-edited")); // a listed file edited in the project
  put(dst, OLD, rec("fk-o-removed-upstream")); // shipped by an older release, gone now
  put(dst, PLANTED, rec("fk-p-planted", "genre", "casual/puzzle/solitaire-mahjong"));
  put(
    dst,
    ".playdreams/var/state/scope-state.json",
    JSON.stringify({ stage: "gdd", designIntent: { genre: "casual/puzzle/solitaire-mahjong" } }),
  );
  return { src, dst, store };
}

const run = (src, dst, extra = {}) =>
  install({
    sourceRoot: src,
    targetRoot: dst,
    includeCodeTemplates: false,
    engine: null,
    gitTracked: () => [],
    ...extra,
  });

for (const force of [false, true])
  test(`update${force ? " --force" : ""}: listed -> shipped bytes; unlisted and removed -> quarantined`, () => {
    const { src, dst, store } = setup();
    const report = run(src, dst, { force });
    assert.equal(readFileSync(join(dst, UNI), "utf8"), store[UNI], "edited listed file restored");
    assert.equal(readFileSync(join(dst, STORE_INDEX), "utf8"), indexText(store));
    for (const rel of [OLD, PLANTED]) assert.equal(existsSync(join(dst, rel)), false, rel);
    const today = new Date().toISOString().slice(0, 10);
    assert.deepEqual(
      report.quarantinedKnowledge.map((m) => [m.from, m.to]),
      [
        [PLANTED, `${QUARANTINE_DIR}/${today}/civi/genre/casual/puzzle/solitaire-mahjong.jsonl`],
        [OLD, `${QUARANTINE_DIR}/${today}/jen/family/casual/old-genre.jsonl`],
      ],
    );
    for (const m of report.quarantinedKnowledge)
      assert.match(readFileSync(join(dst, m.to), "utf8"), /"status":"approved"/, "moved intact");
    // Selection after the update: exactly the shipped records.
    const r = gatherSources("civi", { root: dst, now: TODAY });
    assert.deepEqual(r.fieldIds, ["fk-f-shipped", "fk-u-shipped"]);
    assert.deepEqual(r.fieldSkipped, []);
  });

test("a store edit made AFTER the update is skipped at selection (A2)", () => {
  const { src, dst } = setup();
  run(src, dst);
  writeFileSync(join(dst, UNI), rec("fk-u-after-update"));
  const r = gatherSources("civi", { root: dst, now: TODAY });
  assert.deepEqual(r.fieldIds, ["fk-f-shipped"]);
  assert.deepEqual(
    r.fieldSkipped.map((s) => s.file),
    [UNI],
  );
});

test("dry run reports without moving; a name clash gets a numbered suffix", () => {
  const { dst } = setup();
  const manifest = { managed: { files: [UNI], directories: [] } };
  const lines = [];
  const dry = quarantineUnlistedKnowledge({
    targetRoot: dst,
    manifest,
    dryRun: true,
    today: TODAY,
    log: (l) => lines.push(l),
  });
  assert.equal(dry.length, 2);
  assert.ok(existsSync(join(dst, OLD)), "dry run moved nothing");
  assert.match(lines.join("\n"), /would move/);
  put(dst, `${QUARANTINE_DIR}/${TODAY}/jen/family/casual/old-genre.jsonl`, "earlier\n");
  const moved = quarantineUnlistedKnowledge({
    targetRoot: dst,
    manifest,
    today: TODAY,
    log: () => {},
  });
  assert.ok(moved.some((m) => m.to.endsWith("old-genre.jsonl.1")));
  assert.equal(
    readFileSync(join(dst, `${QUARANTINE_DIR}/${TODAY}/jen/family/casual/old-genre.jsonl`), "utf8"),
    "earlier\n",
    "an earlier quarantine is never overwritten",
  );
});
