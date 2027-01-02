import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path, { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { SCOPE_STATE } from "../scripts/paths.mjs";
import { buildFingerprint, RESULT_PATH } from "../scripts/reference-route.mjs";
import { COMPLETION_CHECKS } from "../scripts/reference-vocabulary.mjs";
import { initState } from "../scripts/scope-state.mjs";
import {
  referenceCompletionDecision,
  unvalidatedTerminalPayload,
} from "./reference-completion-gate.mjs";
import { runVerifyGate } from "./verify-feature-gate.mjs";

// ── the route-level completion gate (2026-08-11) ─────────────────────────────
// The per-feature gate requires smoke/tests/capture/playerDriven/artWired and has no
// opinion on the reference comparison — so a footage-derived build could be declared
// finished having never been compared to its footage.
test("referenceCompletionDecision fires only for a reference project at stage done", () => {
  assert.equal(referenceCompletionDecision({ referenceProject: true, stage: "done" }).run, true);
  assert.equal(referenceCompletionDecision({ referenceProject: false, stage: "done" }).run, false);
  for (const stage of ["implementation", "gdd", "reconcile", undefined])
    assert.equal(
      referenceCompletionDecision({ referenceProject: true, stage }).run,
      false,
      `stage ${stage} must not demand a route-level comparison`,
    );
});

test("route completion keys on referenceProject at stage done; a REAL initState({mode:'reference'}) ledger with no route result BLOCKS", () => {
  assert.equal(referenceCompletionDecision({ referenceProject: true, stage: "done" }).run, true);
  assert.equal(referenceCompletionDecision({ referenceProject: false, stage: "done" }).run, false);
  const root = makeTempDir("rcg-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    JSON.stringify({ engine: "godot", gameDir: "Game", gameDirMode: "subdir" }),
  );
  const s = initState({ name: "R", mode: "reference", lane: "production" });
  s.stage = "done";
  s.engine = { engineGate: "resolved", engine: "godot" };
  writeFileSync(join(root, SCOPE_STATE), JSON.stringify(s));
  const r = runVerifyGate({ cwd: root, env: {} });
  assert.equal(
    r.block,
    true,
    "today this ledger passes the Stop hook silently — the gate reads the wrong key",
  );
  assert.match(r.payload.reason, /no route result/);
  rmSync(root, { recursive: true, force: true });
});

// ── the unvalidated hold must SAY something, and its acknowledgement has limits ──
// TWO DEFECTS, both found by the 2026-08-18 verification pass.
//
// (1) The hold's list was re-derived from `checks`, a projection onto COMPLETION_CHECKS — so an
//     unverified row outside that list made the route unverified and appeared nowhere, and the hook
//     blocked with "0 could NOT judge this build:" and an empty list. A refusal with no content
//     reads as a broken gate, and the next person's remedy is to switch it off.
// (2) `acknowledgeUnvalidated` is a project-controlled boolean that silenced everything. It is the
//     right answer for "this check cannot judge this dimension" — permanent, nothing to fix — and
//     the wrong one for a LIVE FINDING, which is the same permanent project-controlled opt-out that
//     the schemaVersion ramp was, one layer up.
const routeProject = ({ unverified, acknowledge }) => {
  const root = makeTempDir("route-gate-");
  mkdirSync(path.join(root, ".playdreams/var/state"), { recursive: true });
  mkdirSync(path.join(root, ".playdreams/var/reference"), { recursive: true });
  mkdirSync(path.join(root, "results"), { recursive: true });
  mkdirSync(path.join(root, "Game"), { recursive: true });
  mkdirSync(path.join(root, ".playdreams"), { recursive: true });
  writeFileSync(path.join(root, "Game", "main.gd"), "extends Node");
  writeFileSync(
    path.join(root, ".playdreams/config.json"),
    JSON.stringify({ engine: "godot", gameDir: "Game", gameDirMode: "subdir" }),
  );
  writeFileSync(
    path.join(root, SCOPE_STATE),
    JSON.stringify({
      mode: "reference",
      stage: "done",
      engine: { engineGate: "resolved", engine: "godot" },
    }),
  );
  const route = {
    buildManifest: ["Game"],
    ...(acknowledge ? { acknowledgeUnvalidated: true } : {}),
  };
  writeFileSync(path.join(root, ".playdreams/var/reference/route.json"), JSON.stringify(route));
  // Every completion check a fresh PASS, so the ONLY thing left is the unverified entry.
  const checks = [
    ...COMPLETION_CHECKS.filter((id) => !["perAssetAudits", "smoothnessAudits"].includes(id)).map(
      (id) => ({ id, status: "PASS", exit: 0 }),
    ),
    { id: "perAssetAudit:tile", status: "PASS", exit: 0 },
    { id: "smoothnessAudit:tile", status: "PASS", exit: 0 },
  ];
  writeFileSync(
    path.join(root, RESULT_PATH),
    JSON.stringify({
      ok: true,
      calibration: { status: "validated", dimension: "2d" },
      mayClaimVerified: false,
      unverified,
      checks,
      problems: [],
      fingerprint: buildFingerprint(root, ["Game"]),
    }),
  );
  return root;
};

const LIVE = [
  {
    id: "measurements",
    class: "unresolved-findings",
    reason: "the ledger reported findings",
    needs: "fix them",
  },
];
const INAPPLICABLE = [
  {
    id: "contentRatio",
    class: "cannot-judge",
    reason: "calibrated for 2d",
    needs: "a band for this game",
  },
];
// An engine whose capture path is agent-mediated (Unity): the row RAN and judged real pixels, but no
// runner pinned their provenance. That is a permanent property of the engine, nothing the project can
// fix — so it is acknowledgeable exactly like cannot-judge, and NOT a live finding.
const AGENT_MEDIATED = [
  {
    id: "referenceComparison",
    class: "agent-mediated",
    reason: "captured through the unity editor MCP; no runner pinned its provenance",
    needs: "a runner-owned capture path for this engine",
  },
];

test("FIRES: the hold LISTS the unverified row that caused it, even outside COMPLETION_CHECKS", () => {
  const root = routeProject({ unverified: LIVE, acknowledge: false });
  try {
    const g = runVerifyGate({ cwd: root, env: {} });
    assert.equal(g.block, true);
    assert.match(g.payload.reason, /1 could NOT judge this build/, "the count is real");
    assert.match(
      g.payload.reason,
      /- measurements \[unresolved-findings\]/,
      "and the entry is UNDER it",
    );
    assert.doesNotMatch(g.payload.reason, /0 could NOT judge this build/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("FIRES: acknowledgeUnvalidated does NOT silence a LIVE FINDING", () => {
  const root = routeProject({ unverified: LIVE, acknowledge: true });
  try {
    const g = runVerifyGate({ cwd: root, env: {} });
    assert.equal(
      g.block,
      true,
      "a boolean in a project file may not clear a violation the project can fix",
    );
    assert.match(g.payload.reason, /report LIVE FINDINGS, not/);
    assert.match(g.payload.reason, /Those are not acknowledgeable/);
    assert.doesNotMatch(
      g.payload.reason,
      /"acknowledgeUnvalidated": true/,
      "and it is not offered again as the remedy",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the escape hatch still works for what it was built for: a check that cannot judge", () => {
  const root = routeProject({ unverified: INAPPLICABLE, acknowledge: true });
  try {
    assert.equal(runVerifyGate({ cwd: root, env: {} }).block, false, "acknowledged and released");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const held = routeProject({ unverified: INAPPLICABLE, acknowledge: false });
  try {
    assert.equal(
      runVerifyGate({ cwd: held, env: {} }).block,
      true,
      "and it still holds until acknowledged",
    );
  } finally {
    rmSync(held, { recursive: true, force: true });
  }
});

test("agent-mediated is acknowledgeable exactly like cannot-judge (permanent engine property, not a live finding)", () => {
  const root = routeProject({ unverified: AGENT_MEDIATED, acknowledge: true });
  try {
    assert.equal(runVerifyGate({ cwd: root, env: {} }).block, false, "acknowledged and released");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const held = routeProject({ unverified: AGENT_MEDIATED, acknowledge: false });
  try {
    assert.equal(
      runVerifyGate({ cwd: held, env: {} }).block,
      true,
      "and it holds until acknowledged",
    );
  } finally {
    rmSync(held, { recursive: true, force: true });
  }
});

test("a hold with no per-check entry still says WHY, rather than listing nothing", () => {
  // The fallback that makes "a refusal with no content" unreachable by construction.
  const p = unvalidatedTerminalPayload({
    passed: 13,
    required: 13,
    cannotJudge: [],
    checks: [],
    calibration: { status: "unvalidated", dimension: "3d" },
  });
  assert.match(p.reason, /no per-check entry/);
  assert.match(p.reason, /calibration is unvalidated/);
});
