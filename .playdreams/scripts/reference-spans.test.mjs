import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  loadSpans,
  MIN_SPAN_FRAMES,
  SPAN_ID_RE,
  spanFitProblems,
  spanIndex,
  spanProblems,
  spansVerdict,
  spanWindow,
  TEMPLATE,
} from "./reference-spans.mjs";

const SCRIPT = fileURLToPath(new URL("./reference-spans.mjs", import.meta.url));
const fixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`./__fixtures__/temporal-enumeration/${name}.json`, import.meta.url),
      "utf8",
    ),
  );
const BAD = fixture("spans-bad");
const GOOD = fixture("spans-good");
const forId = (v, id) => v.problems.filter((s) => s.includes(id)).join("\n");

// ── the frozen bad registry ──────────────────────────────────────────────────
// Same discipline every other check in this route is held to: each entry is a way a named window
// fails to be one, demonstrated FIRING here and PASSING on the good registry. A check that has
// never been seen to fail is not known to work.

test("SPAN S1: the colliding intake spelling is refused", () => {
  // `footage-spans.mjs` restarts at `span-01` for every clip, so `span-04` names a different window
  // in every analysis file (gap-log G11). A registry id has to be sayable and unique.
  const p = forId(spansVerdict(BAD), "span-04");
  assert.match(p, /"span-<n>" is reserved/);
  assert.match(p, /is the spelling that already collides across clips/);
});

test("SPAN S2: a span with no clip is a range of integers, not a stretch of footage", () => {
  assert.match(
    forId(spansVerdict(BAD), "level-859-clear"),
    /frame indices are not comparable across clips/,
  );
});

test("SPAN S3: a one-frame span is the bare-frame citation arriving as the cure", () => {
  const p = forId(spansVerdict(BAD), "level-857-open");
  assert.match(p, /is 1 frame\(s\)/);
  assert.match(p, /a frame with a name/);
  assert.equal(MIN_SPAN_FRAMES, 2);
});

test("SPAN S4: a quoted fps does not weaken the arithmetic, it removes it", () => {
  // The lesson `citationProblems` learned the expensive way: present is not usable.
  assert.match(forId(spansVerdict(BAD), "level-858-clear"), /must be a positive finite NUMBER/);
});

test("SPAN S5: two frame numbers are not boundaries", () => {
  const p = forId(spansVerdict(BAD), "level-856-clear");
  assert.match(p, /must declare `boundaries` \{start, end\}/);
  assert.match(p, /a window nobody can dispute is a window nobody checked/);
});

test("SPAN S6: two names for one window is the re-derivation problem arriving as two entries", () => {
  const p = spansVerdict(BAD).problems.join("\n");
  assert.match(p, /cover the IDENTICAL window \(clip-06 f_1200\.\.f_2400\)/);
  assert.match(p, /is the re-derivation this registry exists to stop/);
});

test("SPAN S7: a duplicate id is worse than no id", () => {
  assert.match(spansVerdict(BAD).problems.join("\n"), /duplicate span id tower-rotation-sweep/);
});

test("SPAN S8: an unresolvable bound is prose with a schema around it", () => {
  assert.match(forId(spansVerdict(BAD), "level-855-clear"), /carries no readable f_#### index/);
});

test("SPAN: every entry in the frozen BAD registry is refused, and the GOOD one validates clean", () => {
  // Verdict-level, not `spanProblems`-level: two of these entries are individually well-formed and
  // defective only in relation to each other (one window, two names), which is a whole-registry
  // property and must be demonstrated as one.
  const bad = spansVerdict(BAD);
  assert.equal(bad.ok, false);
  for (const [i, s] of BAD.spans.entries())
    assert.ok(
      spanProblems(s, i).length || bad.problems.some((p) => p.includes(s.id)),
      `spans[${i}] (${s.id}) was frozen as a defect and is no longer refused`,
    );
  const good = spansVerdict(GOOD);
  assert.deepEqual(good.problems, []);
  assert.equal(good.counts.total, 4);
  assert.deepEqual(good.ids, [
    "level-860-clear",
    "level-855-clear",
    "level-859-clear",
    "tower-rotation-sweep",
  ]);
});

// ── the id shape ─────────────────────────────────────────────────────────────
test("SPAN: the id shape admits a name and refuses a number", () => {
  for (const ok of ["level-860-clear", "wave-3-spawn", "boss-phase-two", "clip01-level-855"])
    assert.ok(SPAN_ID_RE.test(ok), ok);
  for (const bad of [
    "span04",
    "04-span",
    "Level-860-Clear",
    "level 860 clear",
    "level_860_clear",
    "level860",
    "",
  ])
    assert.ok(!SPAN_ID_RE.test(bad), bad);
});

// ── the join a citing record runs ────────────────────────────────────────────
test("SPAN: the fit check reports WHY, never a bare boolean", () => {
  const span = GOOD.spans.find((s) => s.id === "level-860-clear");
  const inside = {
    spanRef: "level-860-clear",
    span,
    clip: "clip-01",
    fps: 29.629,
    min: 3622,
    max: 6965,
  };
  assert.deepEqual(spanFitProblems(inside, "(M-1)"), []);
  assert.match(
    spanFitProblems({ ...inside, span: undefined }, "(M-1)").join("\n"),
    /is not in the span registry/,
  );
  assert.match(
    spanFitProblems({ ...inside, clip: "clip-06" }, "(M-1)").join("\n"),
    /not comparable across clips/,
  );
  assert.match(
    spanFitProblems({ ...inside, fps: 60 }, "(M-1)").join("\n"),
    /f_03622 is not the same instant in both/,
  );
  assert.match(
    spanFitProblems({ ...inside, max: 9999 }, "(M-1)").join("\n"),
    /falls outside span "level-860-clear"/,
  );
  assert.match(
    spanFitProblems({ ...inside, min: 1 }, "(M-1)").join("\n"),
    /falls outside span "level-860-clear"/,
  );
  // A span whose OWN bounds do not resolve cannot vouch for anything that cites it.
  assert.match(
    spanFitProblems({ ...inside, span: { ...span, fromFrame: "nonsense.png" } }, "(M-1)").join(
      "\n",
    ),
    /whose own bounds do not resolve/,
  );
});

test("SPAN: the index and the window resolve", () => {
  const idx = spanIndex(GOOD);
  assert.equal(idx.size, 4);
  assert.deepEqual(spanWindow(idx.get("level-860-clear")), {
    clip: "clip-01",
    fps: 29.629,
    min: 3622,
    max: 6965,
  });
  assert.equal(spanWindow({ fromFrame: "x", toFrame: "y" }), null);
});

// ── the CLI ──────────────────────────────────────────────────────────────────
test("SPAN: an ABSENT registry is the normal starting state, not a failure", () => {
  // An honest answer that is expensive to give gets laundered into the flattering one. A project
  // with no registry must not be told it has failed something.
  const dir = makeTempDir("spans-");
  const r = spawnSync(process.execPath, [SCRIPT, "--file", join(dir, "nothing.json")], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /no span registry/);
  assert.equal(loadSpans(join(dir, "nothing.json")), null);
});

test("SPAN: the CLI fires on the bad registry and passes on the good one", () => {
  const dir = makeTempDir("spans-");
  const bad = join(dir, "bad.json");
  const good = join(dir, "good.json");
  writeFileSync(bad, JSON.stringify(BAD));
  writeFileSync(good, JSON.stringify(GOOD));
  const fired = spawnSync(process.execPath, [SCRIPT, "--file", bad], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.equal(fired.status, 1);
  assert.match(fired.stderr, /problem\(s\) in/);
  const passed = spawnSync(process.execPath, [SCRIPT, "--file", good], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /level-860-clear/);
  // The ceiling, printed with the verdict: a resolvable span is not thereby the RIGHT span.
  assert.match(passed.stdout, /makes NO claim that a span is the RIGHT window/);
});

test("SPAN: --resolve prints the window, and --used-by reports the citation shape", () => {
  const dir = makeTempDir("spans-");
  const good = join(dir, "good.json");
  const meas = join(dir, "m.json");
  writeFileSync(good, JSON.stringify(GOOD));
  writeFileSync(
    meas,
    JSON.stringify({
      measurements: [
        { id: "M-1", enumeration: { spanRef: "level-860-clear" } },
        { id: "M-2", enumeration: { spanRef: "level-999-clear" } },
        { id: "M-3" },
      ],
    }),
  );
  const resolved = spawnSync(
    process.execPath,
    [SCRIPT, "--file", good, "--resolve", "level-860-clear"],
    { windowsHide: true, encoding: "utf8" },
  );
  assert.equal(resolved.status, 0);
  assert.match(resolved.stdout, /"min": 3622/);
  const used = spawnSync(process.execPath, [SCRIPT, "--file", good, "--used-by", meas], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.equal(used.status, 0);
  // THE NUMBER THIS REGISTRY WAS BUILT FROM, re-runnable rather than remembered.
  assert.match(used.stdout, /citing a span: 2 \| citing a bare frame only: 1/);
  assert.match(used.stdout, /cited but NOT registered: level-999-clear/);
  assert.match(used.stdout, /registered but never cited: level-855-clear/);
});

test("SPAN: the shipped template is itself a valid registry", () => {
  assert.deepEqual(spansVerdict(TEMPLATE).problems, []);
});
