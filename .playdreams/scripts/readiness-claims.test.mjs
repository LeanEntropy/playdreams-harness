import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  CLAIM_PATTERNS,
  lint,
  NON_CLAIMS,
  NOT_RUN,
  parseArgs,
  readinessLines,
  readinessOk,
  run,
  scanArtifact,
  scanSuffixes,
} from "./readiness-claims.mjs";

const tmp = () => makeTempDir("rclaims-");

/** A project root with the artifacts the lint scans. */
function project({ status, evidence = true, results = {}, companion = null, verify = null }) {
  const root = tmp();
  mkdirSync(join(root, "results"), { recursive: true });
  if (status) {
    const dir = join(root, "evidence");
    if (evidence) mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(root, "results", "reference-comparison.json"),
      JSON.stringify({
        referenceComparison: { status, screen: "gameplay", evidenceDir: dir, invariants: [] },
      }),
    );
  }
  for (const [name, body] of Object.entries(results))
    writeFileSync(
      join(root, "results", name),
      typeof body === "string" ? body : JSON.stringify(body),
    );
  if (verify) {
    mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
    writeFileSync(
      join(root, ".playdreams", "var", "state", "feature-verify.json"),
      JSON.stringify(verify, null, 1),
    );
  }
  if (companion) {
    mkdirSync(join(root, ".playdreams", "var", "companion"), { recursive: true });
    writeFileSync(join(root, ".playdreams", "var", "companion", "readiness.html"), companion);
  }
  return root;
}

// --- the literal strings -------------------------------------------------------------------------

test("THE THREE GATE LINES ARE THE LITERAL STRINGS THE PLAN DECLARES (§5.3)", () => {
  assert.deepEqual(
    readinessLines({ artWired: "PASS", artDecency: "PASS", referenceComparison: "PASS" }),
    [
      "artWired:            PASS — wiring only; resemblance not evaluated",
      "artDecency:          PASS — known broken-art detectors only",
      "referenceComparison: PASS",
    ],
  );
});

test("referenceComparison DEFAULTS TO NOT RUN, and NOT RUN IS NEVER A PASS", () => {
  assert.equal(readinessLines()[2], "referenceComparison: NOT RUN");
  assert.equal(NOT_RUN, "NOT RUN");
  assert.equal(readinessOk({}), false);
  assert.equal(readinessOk({ referenceComparison: NOT_RUN }), false);
  assert.equal(readinessOk({ referenceComparison: "FAIL" }), false);
  assert.equal(readinessOk({ referenceComparison: "PASS" }), true);
});

test("THE NON-CLAIM SUFFIXES ARE UNALTERED", () => {
  assert.equal(NON_CLAIMS.artWired, "wiring only; resemblance not evaluated");
  assert.equal(NON_CLAIMS.artDecency, "known broken-art detectors only");
  assert.equal(
    "referenceComparison" in NON_CLAIMS,
    false,
    "the gate that MAY claim carries no non-claim",
  );
});

test("a gate line stated without its non-claim is a problem", () => {
  const bad = scanSuffixes(
    "readiness.md",
    "artWired:            PASS\nartDecency:          PASS — known broken-art detectors only\n",
  );
  assert.equal(bad.length, 1);
  assert.equal(bad[0].gate, "artWired");
  assert.equal(bad[0].line, 1);
  assert.equal(
    scanSuffixes("x", readinessLines({ artWired: "PASS", artDecency: "PASS" }).join("\n")).length,
    0,
  );
});

// --- the claim scanner ----------------------------------------------------------------------------

test("FIRES: a readiness artifact claiming resemblance with no comparison behind it", () => {
  const root = project({
    status: null,
    companion: "<p>The build now resembles the reference footage.</p>",
  });
  const r = lint(root);
  assert.equal(r.ok, false);
  assert.equal(r.referenceComparison.status, "NOT RUN");
  assert.match(r.problems[0], /claims "resembles" while referenceComparison is NOT RUN/);
});

test("FIRES: every phrase the plan names", () => {
  for (const [text, phrase] of [
    ["the art resembles what the footage shows", "resembles"],
    ["this screen is reference-faithful", "reference-faithful"],
    ["the board is faithful to the reference", "faithful to the reference"],
    ["it looks like the reference now", "looks like the reference"],
    ["the tile art matches the reference", "matches"],
  ]) {
    const found = scanArtifact("a.json", text);
    assert.ok(
      found.some((f) => f.phrase === phrase),
      `"${text}" should fire ${phrase}`,
    );
  }
});

test("DOES NOT FIRE ON THE GAME'S OWN VOCABULARY: 'Matches 10', match_made, matching tiles", () => {
  for (const innocent of [
    '"hudMatches": 10',
    "Matches 0",
    "match_made fires when two tiles match in the tray",
    "matched pair removed",
    "the matching rule is own-slot-only",
  ])
    assert.deepEqual(scanArtifact("a.json", innocent), [], `"${innocent}" must not fire`);
});

test("'matches' fires only NEAR a word naming the reference — that is the whole scoping rule", () => {
  assert.equal(scanArtifact("a", "the board matches").length, 0);
  assert.equal(scanArtifact("a", "the board matches the reference").length, 1);
  assert.equal(scanArtifact("a", "the reference is matched by this build").length, 1);
  const far = `matches${" x".repeat(60)} reference`;
  assert.equal(
    scanArtifact("a", far).length,
    0,
    "beyond the window it is not a claim about the reference",
  );
});

// --- the gate the claim needs ---------------------------------------------------------------------

test("PASSES: the same claim, once the comparison passed and its bundle is on disk", () => {
  const root = project({
    status: "PASS",
    companion: "<p>The build resembles the reference footage.</p>",
  });
  const r = lint(root);
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  assert.equal(r.claims.length, 1);
});

test("FIRES: a PASS whose evidence bundle directory is not there", () => {
  const root = project({
    status: "PASS",
    evidence: false,
    companion: "<p>resembles the reference</p>",
  });
  const r = lint(root);
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /PASS with no evidence bundle on disk/);
});

test("FIRES: a comparison that ran and FAILED does not license the claim", () => {
  const root = project({ status: "FAIL", companion: "<p>faithful to the reference</p>" });
  assert.equal(lint(root).ok, false);
});

test("PASSES: an artifact that makes no resemblance claim needs no comparison", () => {
  const root = project({
    status: null,
    verify: { artWired: { ok: true, nonClaim: NON_CLAIMS.artWired } },
    results: { "art-crop-audit.json": { ok: true, mode: "family", over: [] } },
  });
  const r = lint(root);
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  assert.equal(r.claims.length, 0);
  assert.equal(r.referenceComparison.status, "NOT RUN");
});

test("the results/*.json reports are scanned too, not just the Companion page", () => {
  const root = project({
    status: null,
    results: { "run.json": { note: "the screen resembles the footage" } },
  });
  const r = lint(root);
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /results[\\/]run\.json/);
});

// --- CLI ------------------------------------------------------------------------------------------

test("the CLI prints the three lines and exits on the verdict", () => {
  const out = [];
  const root = project({ status: null, companion: "<p>resembles the reference</p>" });
  const { ok } = run(["--root", root], (s) => out.push(s));
  assert.equal(ok, false);
  assert.equal(out[0], "artWired:            NOT RUN — wiring only; resemblance not evaluated");
  assert.equal(out[2], "referenceComparison: NOT RUN");
  assert.equal(out.at(-1), "readiness-claims: FAIL");
});

test("--render prints the lines and asserts nothing", () => {
  const out = [];
  const root = project({ status: null, companion: "<p>resembles the reference</p>" });
  const { ok } = run(["--root", root, "--render"], (s) => out.push(s));
  assert.equal(ok, true);
  assert.equal(out.length, 3);
});

test("the CLI refuses an unknown flag", () => {
  assert.throws(() => parseArgs(["--nope", "x"]), /unknown flag --nope/);
  assert.throws(() => parseArgs(["--root"]), /--root needs a value/);
});

test("every declared claim pattern is a real RegExp with an id", () => {
  for (const p of CLAIM_PATTERNS) {
    assert.ok(p.re instanceof RegExp, `${p.id} is not a RegExp`);
    assert.equal(typeof p.id, "string");
  }
});

// --- FINAL MODE (2026-08-11) ---------------------------------------------------------------------
// The default mode answers a narrow question — does any artifact CLAIM resemblance it
// cannot back — so a build with no such phrase passed while referenceComparison sat at
// NOT RUN. `readinessOk()` was correct, exported, tested, and called by nothing.

test("FINAL MODE: a build with no resemblance claim still FAILS while the comparison is NOT RUN", () => {
  const root = project({ status: null }); // no comparison record at all
  assert.equal(lint(root).ok, true, "default mode: nothing claims resemblance, so nothing fails");
  const f = lint(root, { final: true });
  assert.equal(f.ok, false);
  assert.match(f.problems.join("\n"), /FINAL MODE: referenceComparison is NOT RUN/);
  assert.match(f.problems.join("\n"), /NOT RUN is never a pass/);
});

test("FINAL MODE: a FAILing comparison is not a pass either", () => {
  const f = lint(project({ status: "FAIL" }), { final: true });
  assert.equal(f.ok, false);
  assert.match(f.problems.join("\n"), /referenceComparison is FAIL/);
});

test("FINAL MODE: PASS with no evidence bundle on disk is a claim, not a record", () => {
  const f = lint(project({ status: "PASS", evidence: false }), { final: true });
  assert.equal(f.ok, false);
  assert.match(f.problems.join("\n"), /evidence bundle is not on disk/);
});

test("FINAL MODE passes on a backed PASS, and the flag is off by default", () => {
  const root = project({ status: "PASS" });
  assert.equal(lint(root, { final: true }).ok, true);
  assert.equal(lint(root).final, false);
  assert.equal(parseArgs([]).final, false);
  assert.equal(parseArgs(["--final"]).final, true);
  assert.equal(parseArgs(["--final=false"]).final, false);
});
