// memory-transcript-audit: a record a later transcript contradicts is flagged, a record the
// transcript backs passes, an unrelated one is no-evidence — and a replay-block copy of a record
// is never evidence for it. Report-only: the log is byte-identical afterwards.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { classifyRecord, keyTerms } from "./lib/memory-claim-audit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { BLOCK_OPEN } from "./memory-replay.mjs";
import { auditMemory, formatAudit } from "./memory-transcript-audit.mjs";
import { DESIGN_LOG } from "./paths.mjs";
import { build, entry, makeStore } from "./transcript-search.fixtures.test.mjs";

const LOG = [
  "# Design log",
  "",
  "## 1. Biome via the vendored binary (2026-10-01)",
  "Run biome through the vendored node_modules binary; its config lives in biome.json.",
  "",
  "## 2. Tile base is a generated image (2026-10-02)",
  "The tile_base.png is produced by jen-generate.mjs with a transparent background.",
  "",
  "## 3. Economy sink pacing (2026-10-03)",
  "Coin sinks scale with chapter_length from the balancing sheet.",
  "",
].join("\n");

async function fixture() {
  const root = makeTempDir("ph-memaudit-");
  const log = join(root, DESIGN_LOG);
  mkdirSync(dirname(log), { recursive: true });
  writeFileSync(log, LOG);
  const { store, write } = makeStore("ph-memaudit-store-");
  const ts = { timestamp: "2026-10-05T10:00:00.000Z" };
  write(root, "s1", [
    entry(
      root,
      "s1",
      "Do not run biome from node_modules any more: the vendored binary is broken.",
      "assistant",
      ts,
    ),
    entry(
      root,
      "s1",
      "Regenerated tile_base.png with jen-generate.mjs, transparent background as before.",
      "assistant",
      ts,
    ),
    // A dispatch prompt carrying the replay block: a COPY of record 3, never evidence for it.
    entry(
      root,
      "s1",
      `${BLOCK_OPEN}\n> Coin sinks scale with chapter_length from the balancing sheet.`,
      "user",
      ts,
    ),
  ]);
  await build(root, store);
  return { root, log };
}

test("contradicted is flagged, supported passes, unrelated is no-evidence", async () => {
  const { root, log } = await fixture();
  const { rows, error } = await auditMemory({
    root,
    agents: ["civi"],
    now: "2026-11-01T00:00:00Z",
  });
  assert.equal(error, null);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by["design-log#1"].verdict, "contradicted");
  assert.match(by["design-log#1"].evidence[0].sentence, /Do not run biome/);
  assert.equal(by["design-log#2"].verdict, "supported");
  assert.equal(by["design-log#3"].verdict, "no-evidence", "a replay-block copy is not evidence");
  const text = formatAudit(rows);
  assert.match(text, /1 contradicted, 1 supported, 1 no-evidence, 0 unchecked/);
  assert.match(text, /\[contradicted\] civi design-log#1/);
  assert.ok(!text.includes("[supported]"), "supported records are listed only with --all");
  assert.equal(readFileSync(log, "utf8"), LOG, "report-only: the log is untouched");
});

test("a disagreeing sentence from BEFORE the record's date does not contradict it", () => {
  const rec = {
    heading: "## 1. Biome (2026-10-01)",
    body: "Run biome through the vendored node_modules binary.",
  };
  const hits = [
    { text: "Do not run biome from node_modules.", ts: "2026-09-01T00:00:00Z", source: "x:1" },
  ];
  assert.equal(classifyRecord(rec, hits).verdict, "no-evidence");
});

test("a record with too few distinctive terms is unchecked, not judged", () => {
  const rec = { heading: "## Note (2026-10-01)", body: "Keep it short." };
  assert.ok(keyTerms(rec).length < 3);
  const r = classifyRecord(rec, [{ text: "Keep it short.", source: "x:1" }]);
  assert.equal(r.verdict, "unchecked");
});

test("without an index the audit reports the error instead of a verdict", async () => {
  const root = makeTempDir("ph-memaudit-noidx-");
  mkdirSync(dirname(join(root, DESIGN_LOG)), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), LOG);
  const { error } = await auditMemory({ root, agents: ["civi"] });
  assert.match(error, /no index/);
});
