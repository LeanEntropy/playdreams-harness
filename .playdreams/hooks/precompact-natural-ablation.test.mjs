// THE ANCHOR ABLATION, NATURAL-CORPUS ARM. The fixture arm in precompact-baseline-anchors.test.mjs
// saturates the tail by construction, so its OFF arm CANNOT retain a needle: it proves that
// anchors recover what a ten-bullet summary drops, and nothing more. This arm removes the
// construction — real transcripts of THIS project, needles taken from the first 30% of each
// conversation by a regex written HERE (never the anchor module's own), the real PreCompact hook
// run twice per transcript.
//
// IT IS A MEASUREMENT, NOT A THRESHOLD. The only assertion is `ON >= OFF`; the numbers are
// printed and go into _memory-budget.md dated. There are no real transcripts on a fresh machine
// or in CI, so it SKIPS with a reason rather than passing vacuously.
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { test } from "node:test";
import { HARNESS_ROOT } from "../scripts/paths.mjs";
import {
  candidateTranscripts,
  projectRoots,
  projectsStoreDir,
} from "../scripts/transcript-index.mjs";
import { makeSession, outputs, runWithHome } from "./precompact-fixture.test.mjs";
import { readTranscriptMessages } from "./transcript-extract.mjs";

const MAX_TRANSCRIPTS = 10;
const MIN_MESSAGES = 200;
const MAX_BYTES = 24 * 1024 * 1024;
const HEAD_FRACTION = 0.3;
const MAX_NEEDLES = 12;

/**
 * The needles, found by an INDEPENDENT regex: identifier-shaped path tokens. Written here on
 * purpose — reusing ANCHOR_CATEGORIES would make the ON arm score against its own definition of
 * what counts, which is the circularity this arm exists to avoid.
 */
const NEEDLE_RE = /\b(?:res:\/\/)?[A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:gd|tscn|mjs)\b/g;

function needlesFromHead(messages) {
  // NO tail filter. Excluding needles the tail repeats would hand the OFF arm a set it cannot
  // possibly retain — which is precisely the construction this arm exists to remove.
  const head = messages.slice(0, Math.max(1, Math.floor(messages.length * HEAD_FRACTION)));
  const counts = new Map();
  for (const m of head) {
    for (const hit of m.text.match(NEEDLE_RE) ?? []) {
      if (hit.length < 8 || hit.length > 80) continue;
      counts.set(hit, (counts.get(hit) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_NEEDLES)
    .map(([id]) => id);
}

async function runArm(entriesPath, anchorsOn) {
  const { root, fakeHome } = makeSession(
    `ph-natural-${anchorsOn ? "on" : "off"}-${Math.random().toString(36).slice(2, 8)}-`,
  );
  const saved = process.env.PLAYDREAMS_ANCHORS;
  process.env.PLAYDREAMS_ANCHORS = anchorsOn ? "1" : "0";
  try {
    await runWithHome(fakeHome, { root, hookInput: { transcript_path: entriesPath } });
  } finally {
    if (saved === undefined) delete process.env.PLAYDREAMS_ANCHORS;
    else process.env.PLAYDREAMS_ANCHORS = saved;
  }
  const { dated, notes } = outputs(root);
  return dated + notes;
}

async function sample() {
  const roots = projectRoots(HARNESS_ROOT);
  let files = [];
  try {
    files = await candidateTranscripts(roots, projectsStoreDir());
  } catch {
    return [];
  }
  const out = [];
  // Newest first: the most recent sessions are the ones whose conventions still hold.
  const withStat = [];
  for (const f of files) {
    try {
      const st = statSync(f);
      if (st.size <= MAX_BYTES && st.size > 0) withStat.push({ f, mtime: st.mtimeMs });
    } catch {
      /* raced away */
    }
  }
  withStat.sort((a, b) => b.mtime - a.mtime);
  for (const { f } of withStat) {
    if (out.length >= MAX_TRANSCRIPTS) break;
    let messages;
    try {
      // The SAME reader the hook uses, with the same limits — the needles have to be facts the
      // hook could have kept, not facts a more generous reader could see.
      messages = readTranscriptMessages(f);
    } catch {
      continue;
    }
    if (messages.length < MIN_MESSAGES) continue;
    const needles = needlesFromHead(messages);
    if (!needles.length) continue;
    out.push({ path: f, messages: messages.length, needles });
  }
  return out;
}

test("ANCHORS ablation, NATURAL corpus: recall OFF vs ON over real transcripts", async (t) => {
  const chosen = await sample();
  if (!chosen.length) {
    t.skip(
      "no real Claude Code transcripts for this project with >= " +
        `${MIN_MESSAGES} messages and an early path needle — nothing to measure here`,
    );
    return;
  }

  const rows = [];
  let offTotal = 0;
  let onTotal = 0;
  let needleTotal = 0;
  for (const c of chosen) {
    // The hook takes a PATH, and these are the real ones — copied nowhere, read in place.
    const off = await runArm(c.path, false);
    const on = await runArm(c.path, true);
    const hit = (text) => c.needles.filter((n) => text.includes(n)).length;
    const o = hit(off);
    const n = hit(on);
    offTotal += o;
    onTotal += n;
    needleTotal += c.needles.length;
    rows.push({
      file: c.path.split(/[\\/]/).pop(),
      msgs: c.messages,
      n: c.needles.length,
      off: o,
      on: n,
    });
  }

  const pct = (h) => `${((100 * h) / Math.max(1, needleTotal)).toFixed(1)}%`;
  console.log(
    [
      "",
      `ANCHOR ABLATION - NATURAL CORPUS (${new Date().toISOString().slice(0, 10)})`,
      `  ${"transcript".padEnd(40)} ${"msgs".padStart(6)} ${"needles".padStart(8)} ${"OFF".padStart(5)} ${"ON".padStart(5)}`,
      ...rows.map(
        (r) =>
          `  ${r.file.slice(0, 40).padEnd(40)} ${String(r.msgs).padStart(6)} ${String(r.n).padStart(8)} ${String(r.off).padStart(5)} ${String(r.on).padStart(5)}`,
      ),
      `  TOTAL over ${rows.length} transcript(s): needles ${needleTotal}, ` +
        `OFF ${offTotal} (${pct(offTotal)})  ON ${onTotal} (${pct(onTotal)})`,
      "",
    ].join("\n"),
  );

  // A measurement, not a threshold: the only thing that must hold is that the index does not
  // make recall WORSE on transcripts nobody built for it.
  assert.ok(
    onTotal >= offTotal,
    `anchors made recall worse on the natural corpus: OFF ${offTotal} vs ON ${onTotal}`,
  );
});

test("NATURAL corpus: the needle regex is independent of the anchor module's categories", () => {
  // If this arm reused ANCHOR_CATEGORIES it would grade the ON arm against its own definition of
  // what counts as an identifier, which is exactly the circularity the fixture arm was accused of.
  const text = "edited Game/scripts/tile_board.gd and res://scenes/ui/Hud.tscn via run-smoke.mjs";
  assert.deepEqual(text.match(NEEDLE_RE) ?? [], [
    "Game/scripts/tile_board.gd",
    "res://scenes/ui/Hud.tscn",
    "run-smoke.mjs",
  ]);
});
