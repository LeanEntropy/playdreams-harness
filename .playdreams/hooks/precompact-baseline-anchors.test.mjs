// THE LEARNING BASELINE — the anchor ablation. Session identity and content fidelity are in
// precompact-baseline.test.mjs, the write budget in precompact-baseline-budget.test.mjs, and the
// shared transcript/HOME fixtures in precompact-fixture.mjs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { MEMORY_BUDGET_CHARS, overflowPathFor } from "../scripts/memory-write.mjs";
import { datedMemory } from "../scripts/paths.mjs";
import {
  assistantEntry,
  jsonl,
  makeSession,
  outputs,
  runWithHome,
  TODAY,
  userEntry,
} from "./precompact-fixture.test.mjs";
import {
  ANCHOR_CATEGORIES,
  ANCHOR_CHAR_CAP,
  collectAnchors,
  formatAnchors,
} from "./transcript-anchors.mjs";
import { readTranscriptMessages } from "./transcript-extract.mjs";

// ---------------------------------------------------------------------------------------------
// THE ANCHOR ABLATION — SATURATED-TAIL ARM. Hermes Agent reports a 23.3 -> 60.0 recall gain for
// a very similar index, but that run bundled seven changes and ran no ablation, so it is not
// evidence about OURS. This measures ours on a fixture: one transcript, the same hook run twice
// (PLAYDREAMS_ANCHORS=0 / 1), recall of a planted needle set computed per category and overall,
// both arms printed.
//
// WHAT IT CAN AND CANNOT SHOW. The fixture saturates the tail on purpose, so the OFF arm CANNOT
// retain anything under the summary's last-10/12 policy: its 0/10 is a property of the
// construction. The honest, bounded claim is ANCHORS RECOVER WHAT A TEN-BULLET SUMMARY DROPS.
// The general case is a different question — precompact-natural-ablation.test.mjs measures it
// over real sessions.
//
// It also carries the structural mitigation for the named failure mode — the regexes silently
// matching nothing after a path convention changes, leaving an index that merely looks short:
// the fixture plants ONE identifier per category and the test FAILS when any category yields zero.

/** One planted needle per anchor category, half in prose and half in tool ARGUMENTS. */
const NEEDLES = [
  {
    cat: "errors",
    id: "ERR_FILE_CANT_OPEN",
    say: "The boot smoke failed with ERR_FILE_CANT_OPEN on the very first run.",
  },
  {
    cat: "resources",
    id: "res://scenes/board/Board.tscn",
    tool: { name: "Read", input: { file_path: "res://scenes/board/Board.tscn" } },
  },
  {
    cat: "scripts",
    id: "run-smoke.mjs",
    tool: {
      name: "Bash",
      input: { command: "node .playdreams/scripts/run-smoke.mjs --scene main --seed 7" },
    },
  },
  {
    cat: "files",
    id: "Game/scripts/tile_board.gd",
    tool: {
      name: "Edit",
      input: { file_path: "Game/scripts/tile_board.gd", old_string: "a", new_string: "b" },
    },
  },
  { cat: "scenes", id: "HudRoot", say: "Restyled HudRoot.tscn to match the approved theme." },
  {
    cat: "autoloads",
    id: "GameDirector",
    say: "Registered the autoload GameDirector so run state survives a scene change.",
  },
  {
    cat: "tests",
    id: "test_board_seeds_deterministically",
    say: "Added test_board_seeds_deterministically to the GUT suite and it is green.",
  },
  { cat: "gates", id: "C_readiness", say: "Stamped C_readiness after the readiness check passed." },
  { cat: "scopeKeys", id: "fixBudget", say: "Raised the feature fixBudget to 5 for this pass." },
  {
    cat: "features",
    id: "tile-cascade",
    say: "Wrote docs/features/tile-cascade.md for the cascade rule.",
  },
];

/**
 * A transcript far longer than the bounded notes can hold, with the needles spread early, middle
 * and late, and its tail saturated with unrelated tool calls so no planted identifier can survive
 * merely by sitting inside the twelve lines the "Files & Commands Touched" section keeps.
 * That saturation is what BOUNDS this arm's claim (see the header).
 */
function plantedEntries({ fillerPerNeedle = 6 } = {}) {
  const entries = [];
  let step = 0;
  for (const n of NEEDLES) {
    for (let i = 0; i < fillerPerNeedle; i++) {
      entries.push(
        assistantEntry([{ type: "text", text: `Routine step ${step} ${"z".repeat(200)}` }]),
      );
      entries.push(userEntry(`Routine request ${step} ${"q".repeat(220)}`));
      step += 1;
    }
    entries.push(
      n.tool
        ? assistantEntry([
            { type: "text", text: "Working on it." },
            { type: "tool_use", ...n.tool },
          ])
        : assistantEntry([{ type: "text", text: n.say }]),
    );
  }
  for (let i = 0; i < 20; i++) {
    entries.push(
      assistantEntry([
        {
          type: "tool_use",
          name: "Bash",
          input: { command: `node .playdreams/scripts/routine-${i}.mjs --check` },
        },
      ]),
    );
  }
  return entries;
}

async function runArm(prefix, entries, anchorsOn, { seedManual = null } = {}) {
  const { root, fakeHome, projectDir } = makeSession(prefix);
  const path = join(projectDir, "s.jsonl");
  writeFileSync(path, jsonl(entries));
  if (seedManual) {
    mkdirSync(join(root, dirname(datedMemory(TODAY))), { recursive: true });
    writeFileSync(join(root, datedMemory(TODAY)), seedManual);
  }
  const saved = process.env.PLAYDREAMS_ANCHORS;
  process.env.PLAYDREAMS_ANCHORS = anchorsOn ? "1" : "0";
  try {
    await runWithHome(fakeHome, { root, hookInput: { transcript_path: path } });
  } finally {
    if (saved === undefined) delete process.env.PLAYDREAMS_ANCHORS;
    else process.env.PLAYDREAMS_ANCHORS = saved;
  }
  const { dated, notes } = outputs(root);
  return { root, dated, notes, both: dated + notes, transcriptChars: jsonl(entries).length };
}

/** Prose bullets only — the anchor lines are `- <category>: …` and are excluded by that shape. */
const countBullets = (s) =>
  s.split("\n").filter((l) => l.startsWith("- ") && !/^- [a-zA-Z]+: /.test(l)).length;

function recall(arm) {
  const hits = NEEDLES.filter((n) => arm.both.includes(n.id));
  return { n: hits.length, ids: new Set(hits.map((h) => h.id)) };
}

test("ANCHORS ablation (saturated tail): recall with the index off vs on, one fixture", async () => {
  const entries = plantedEntries();
  const off = await runArm("ph-anchor-off-", entries, false);
  const on = await runArm("ph-anchor-on-", entries, true);
  const rOff = recall(off);
  const rOn = recall(on);

  const pct = (h) => `${((100 * h) / NEEDLES.length).toFixed(1)}%`;
  const rows = NEEDLES.map(
    (n) =>
      `  ${n.cat.padEnd(11)} ${n.id.slice(0, 34).padEnd(36)} ${
        rOff.ids.has(n.id) ? "hit " : "MISS"
      }  ${rOn.ids.has(n.id) ? "hit " : "MISS"}`,
  );
  console.log(
    [
      "",
      `ANCHOR ABLATION (SATURATED-TAIL FIXTURE) - N=${NEEDLES.length} needles, ` +
        `transcript ${off.transcriptChars} chars, ` +
        `budget ${MEMORY_BUDGET_CHARS} chars/file`,
      `  ${"category".padEnd(11)} ${"needle".padEnd(36)} OFF   ON`,
      ...rows,
      `  OVERALL recall: OFF ${rOff.n}/${NEEDLES.length} (${pct(rOff.n)})   ` +
        `ON ${rOn.n}/${NEEDLES.length} (${pct(rOn.n)})`,
      `  prose bullets - dated: OFF ${countBullets(off.dated)} / ON ${countBullets(on.dated)}` +
        `, notes: OFF ${countBullets(off.notes)} / ON ${countBullets(on.notes)}`,
      `  file sizes - dated: OFF ${off.dated.length} / ON ${on.dated.length}` +
        `, notes: OFF ${off.notes.length} / ON ${on.notes.length}`,
      "",
    ].join("\n"),
  );

  assert.ok(on.dated.includes("## Anchors"), "the ON arm must actually carry the anchor block");
  assert.ok(!off.dated.includes("## Anchors"), "PLAYDREAMS_ANCHORS=0 must suppress the block");
  assert.ok(on.dated.length <= MEMORY_BUDGET_CHARS, `dated over budget: ${on.dated.length}`);
  assert.ok(on.notes.length <= MEMORY_BUDGET_CHARS, `notes over budget: ${on.notes.length}`);
  // Within this arm's bounds: on a saturated tail, the anchors are what carries an identifier
  // through. NOT evidence about the general case — precompact-natural-ablation.test.mjs is.
  assert.ok(rOn.n >= rOff.n, `anchors made recall WORSE: OFF ${rOff.n} vs ON ${rOn.n}`);
  assert.ok(rOn.n > rOff.n, "anchors are not measurably better — do not ship the section");
});

test("ANCHORS no-silent-zero: every category yields at least one anchor on the planted set", () => {
  // THE failure mode: a convention changes, a regex matches nothing, and the short index still
  // looks plausible. Nothing else in the suite would notice, so this is where it is caught.
  const dir = makeTempDir("ph-anchor-cats-");
  const path = join(dir, "s.jsonl");
  writeFileSync(path, jsonl(plantedEntries({ fillerPerNeedle: 1 })));
  const index = collectAnchors(readTranscriptMessages(path));
  for (const cat of ANCHOR_CATEGORIES) {
    assert.ok((index.get(cat.key) ?? []).length > 0, `category "${cat.key}" matched nothing`);
  }
  for (const n of NEEDLES) {
    const ids = (index.get(n.cat) ?? []).map((e) => e.id);
    assert.ok(
      ids.includes(n.id),
      `${n.cat} lost its planted needle ${n.id}: got ${ids.join(", ")}`,
    );
  }
  const block = formatAnchors(index);
  assert.ok(block.length <= ANCHOR_CHAR_CAP, `anchor block over cap: ${block.length}`);
  assert.ok(block.startsWith("## Anchors"), "the block is a section, not a bare list");
});

test("ANCHORS never displace the pinned manual region", async () => {
  const manual = `# Session Log ${TODAY}\n\n- MANUAL-NOTE-MARKER a human wrote this\n\n`;
  const on = await runArm("ph-anchor-manual-", plantedEntries(), true, { seedManual: manual });
  assert.ok(on.dated.includes("MANUAL-NOTE-MARKER"), "a hand-written line was dropped for anchors");
  assert.ok(on.dated.includes("## Anchors"), "precondition: the anchor block was written");
});

test("ANCHORS displacement: over budget the block survives and prose bullets pay for it", async () => {
  // The ablation fixture above lands UNDER the 6000-char budget, so it displaces nothing. This
  // one pads every turn until the record is genuinely over budget, which is where the priority
  // decision is observable: ANCHOR_PRIORITY (2) is dropped after prose bullets (1), so the
  // identifiers survive and the re-derivable prose is what goes to the overflow file.
  // buildSummary already truncates a task bullet at 300 chars and a work bullet at 200, so
  // padding prose alone cannot push the record over budget — the TOUCHED lines (up to 200 chars
  // each, twelve of them) are the only unbounded axis, so the tail commands are padded too.
  const pad = (s, n) => `${s} ${"y".repeat(Math.max(0, n - s.length - 1))}`;
  const entries = plantedEntries({ fillerPerNeedle: 1 }).map((e) => {
    const blocks = e.message.content;
    if (blocks.length !== 1) return e;
    const b = blocks[0];
    if (b.type === "text" && b.text.startsWith("Routine ")) {
      return { ...e, message: { ...e.message, content: [{ ...b, text: pad(b.text, 460) }] } };
    }
    if (b.type === "tool_use" && typeof b.input?.command === "string") {
      const input = { command: pad(b.input.command, 190) };
      return { ...e, message: { ...e.message, content: [{ ...b, input }] } };
    }
    return e;
  });
  const off = await runArm("ph-anchor-disp-off-", entries, false);
  const on = await runArm("ph-anchor-disp-on-", entries, true);
  const rOff = recall(off);
  const rOn = recall(on);
  console.log(
    [
      "",
      `ANCHOR DISPLACEMENT (over budget) - transcript ${off.transcriptChars} chars`,
      `  dated: OFF ${off.dated.length} chars / ${countBullets(off.dated)} prose bullets` +
        `  ->  ON ${on.dated.length} chars / ${countBullets(on.dated)} prose bullets` +
        `  (displaced ${countBullets(off.dated) - countBullets(on.dated)})`,
      `  notes: OFF ${off.notes.length} chars / ${countBullets(off.notes)} prose bullets` +
        `  ->  ON ${on.notes.length} chars / ${countBullets(on.notes)} prose bullets` +
        `  (displaced ${countBullets(off.notes) - countBullets(on.notes)})`,
      `  recall: OFF ${rOff.n}/${NEEDLES.length}  ON ${rOn.n}/${NEEDLES.length}`,
      "",
    ].join("\n"),
  );
  assert.ok(on.dated.length <= MEMORY_BUDGET_CHARS, `dated over budget: ${on.dated.length}`);
  assert.ok(on.notes.length <= MEMORY_BUDGET_CHARS, `notes over budget: ${on.notes.length}`);
  assert.ok(on.dated.includes("## Anchors"), "the anchor block must survive the squeeze");
  assert.ok(rOn.n >= rOff.n, `anchors made recall worse under budget: ${rOff.n} -> ${rOn.n}`);
  assert.ok(existsSync(join(on.root, overflowPathFor(datedMemory(TODAY)))), "overflow recorded");
});
