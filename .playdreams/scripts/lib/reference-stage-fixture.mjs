// A TEST FIXTURE: build a real temp reference project advanced exactly to a named stage of the
// reference route (reference-stage-order.mjs STAGES). Shared by reference-stage-order.test.mjs and
// the terminal-gate tests (verify-feature-gate, reference-completion-gate) so they all exercise the
// SAME honest 9-stage project rather than hand-stubbing one. Not shipped logic — a test helper.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stampProvenance } from "../feature-verify-record.mjs";
import { encodePng } from "../png-codec.mjs";
import { COMPLETION_CHECKS } from "../reference-completion-checks.mjs";
import { adapterFor, skipDirRe } from "../reference-engine-adapter.mjs";
import { STAGES } from "../reference-stage-order.mjs";
import { initState } from "../scope-state.mjs";
import { buildFingerprint } from "../source-fingerprint.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const adapter = adapterFor("godot");
const cite = { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 };
const LEDGER = {
  schemaVersion: 2,
  measurements: [
    {
      id: "M-001",
      what: "HUD band top",
      value: 120,
      kind: "layout",
      aspect: "20:9",
      resolution: "1080x2400",
      citation: cite,
      evidenceImage: "evidence/M-001.png",
    },
  ],
};
const ABSENCE_COMPLETE = {
  schemaVersion: 1,
  dimension: "2d",
  sweepFps: 30,
  extraction: "clip1-native-30fps",
  screens: [{ id: "gameplay", citation: cite }],
  gaps: [
    {
      id: "tray-capacity",
      question: "how many slots?",
      limitKind: "coverage",
      remedy: "film it",
      disposition: "supplied",
    },
  ],
  families: [
    { id: "tile-face", coverageArgument: { rule: "x", dischargingEvent: "y", citation: cite } },
  ],
};

// A 20x20 opaque, colour-varied frame — passes the capture pixel floor; two identical ones re-judge
// as player-driven (the game does not move on its own).
export function colourPng(seed) {
  const w = 20;
  const h = 20;
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = (i * 7 + seed) % 256;
    data[i * 4 + 1] = (i * 13 + seed) % 256;
    data[i * 4 + 2] = (i * 29 + seed) % 256;
    data[i * 4 + 3] = 255;
  }
  return encodePng({ width: w, height: h, data });
}

// Build a temp reference project advanced exactly to `target` in STAGES. The scope ledger is written
// to disk (for the gate hooks, which read it there) AND returned in `ctx.state`.
export function fixtureProject(target) {
  const idx = STAGES.indexOf(target);
  const reached = (stage) => STAGES.indexOf(stage) <= idx;
  const root = makeTempDir("rso-");
  const w = (rel, body) => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  mkdirSync(join(root, "Game"), { recursive: true });
  mkdirSync(join(root, "docs"), { recursive: true });
  w(
    ".playdreams/config.json",
    JSON.stringify({ engine: "godot", gameDir: "Game", gameDirMode: "subdir" }),
  );

  const state = initState({ name: "R", mode: "reference", lane: "production" });
  state.engine = { engineGate: "resolved", engine: "godot" };
  if (reached("intake")) state.referenceIntake = { status: "validated" };
  if (reached("evidence")) {
    w(".playdreams/var/reference/measurements.json", JSON.stringify(LEDGER));
    w(".playdreams/var/reference/absence-list.json", JSON.stringify(ABSENCE_COMPLETE));
  }
  if (reached("design"))
    w("docs/game-brief.md", "# Core loop\n- pieces circulate until matched [observed M-001]\n");
  if (reached("implementation-authorized")) state.templateScan = { status: "matched" };
  if (reached("implementation")) {
    w("Game/main.gd", "extends Node2D\n");
    state.stage = "implementation";
    state.feature = {
      id: "F-1",
      title: "t",
      startedAt: "2020-01-01T00:00:00.000Z",
      status: "done",
    };
  }

  // The runtime records are REAL from runtime-evidence on (they must PASS featureVerdict). Each later
  // stage turns on exactly one MORE property: provenance (freshness), then the feature epoch (feature-complete).
  if (reached("runtime-evidence")) {
    const featureId = reached("feature-complete") ? "F-1" : "stale-feature";
    const ranAt = reached("feature-complete")
      ? "2020-06-01T00:00:00.000Z"
      : "2019-01-01T00:00:00.000Z";
    mkdirSync(join(root, "shots"), { recursive: true });
    const cap = join(root, "shots", "cap.png");
    const fa = join(root, "shots", "a.png");
    const fb = join(root, "shots", "b.png");
    writeFileSync(cap, colourPng(1));
    writeFileSync(fa, colourPng(2));
    writeFileSync(fb, colourPng(2));
    // The freshness records are produced by the SAME stampProvenance the runners call (terra R1) — the
    // gate now reads a real runner-shaped provenance, not a hand-authored { revision }. Before the
    // freshness stage, provenance is withheld so that predicate stays unmet in isolation.
    const base = (extra) => {
      const rec = { featureId, ranAt, ...extra };
      return reached("freshness")
        ? stampProvenance(rec, { root, engine: "godot", gameDir: "Game" })
        : rec;
    };
    const records = {
      smoke: base({ ok: true, progress: { found: true, screens: 1, stateDelta: true } }),
      tests: base({ ok: true, collected: { tests: 3, scripts: 1, failing: 0 } }),
      capture: base({ pngPath: cap }),
      playerDriven: base({ ok: true, pngPaths: [fa, fb] }),
      artWired: base({ ok: true, wired: 1, imageSlots: 1, wiredFraction: 1 }),
    };
    w(".playdreams/var/state/feature-verify.json", JSON.stringify(records));
  }

  if (reached("route-complete")) {
    const buildManifest = ["Game"];
    const fp = buildFingerprint(root, buildManifest, { skip: skipDirRe(adapter) });
    w(".playdreams/var/reference/route.json", JSON.stringify({ buildManifest }));
    const checks = [
      ...COMPLETION_CHECKS.filter((id) => !["perAssetAudits", "smoothnessAudits"].includes(id)).map(
        (id) => ({ id, status: "PASS", exit: 0 }),
      ),
      { id: "perAssetAudit:tile", status: "PASS", exit: 0 },
      { id: "smoothnessAudit:tile", status: "PASS", exit: 0 },
    ];
    w(
      "results/reference-route.json",
      JSON.stringify({
        ok: true,
        calibration: { status: "validated", dimension: "2d" },
        mayClaimVerified: true,
        unverified: [],
        checks,
        problems: [],
        fingerprint: fp,
      }),
    );
  }

  w(".playdreams/var/state/scope-state.json", JSON.stringify(state));
  return { root, state, engine: "godot", gameDir: "Game", adapter };
}
