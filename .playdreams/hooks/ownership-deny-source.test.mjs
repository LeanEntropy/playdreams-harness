// The ownership refusal names WHERE the refused identity came from. A subagent judged by its
// runtime identity used to be told its identity "came from active-track.json, the SESSION-GLOBAL
// adoption marker" — wrong when that marker held "orchestrator". Message only: decisions are pinned
// to be identical across every source.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { ownershipDecision, writeClaim } from "../scripts/ownership.mjs";
import { decide } from "./ownership-guard.mjs";

const MARKER_WORDING = /SESSION-GLOBAL adoption marker — it is not the identity of a dispatched/;
const write = (file_path, extra = {}) => ({
  tool_name: "Write",
  tool_input: { file_path },
  ...extra,
});

function project(markerTrack) {
  const root = makeTempDir("own-src-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/var/state/active-track.json"),
    `${JSON.stringify({ track: markerTrack })}\n`,
  );
  return root;
}

test("runtime identity: a subagent's refusal names its agent type, not the adoption marker", () => {
  const root = project("orchestrator"); // the live B19 case: marker is orchestrator
  try {
    const v = decide(write("scripts/player.gd", { agent_id: "a1", agent_type: "jen" }), {
      root,
      gameDir: ".",
    });
    assert.equal(v.block, true);
    assert.match(v.reason, /runtime agent identity/);
    assert.match(v.reason, /DISPATCHED SUBAGENT of type 'jen'/);
    assert.match(v.reason, /OWNERSHIP-GRANT/);
    assert.doesNotMatch(v.reason, MARKER_WORDING);
    assert.doesNotMatch(v.reason, /--claim-track/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("adoption marker alone: the refusal keeps the marker wording and the claim remedy", () => {
  const root = project("jen");
  try {
    const v = decide(write("scripts/player.gd"), { root, gameDir: "." });
    assert.equal(v.block, true);
    assert.match(v.reason, MARKER_WORDING);
    assert.match(v.reason, /active-track\.json/);
    assert.match(v.reason, /--claim-track <jen\|civi\|dani\|dev>/);
    assert.doesNotMatch(v.reason, /runtime agent identity/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("claims + marker: the refusal names the track claims as well as the marker", () => {
  const root = project("jen");
  try {
    writeClaim("jen", { root, id: "c1" });
    const v = decide(write("scripts/player.gd"), { root, gameDir: "." });
    assert.equal(v.block, true);
    assert.match(v.reason, /live track claims \(\.playdreams\/var\/state\/track-claims\/\)/);
    assert.match(v.reason, /--release-track/);
    assert.doesNotMatch(v.reason, MARKER_WORDING);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ambiguous claims + marker: the two-identities remedy is unchanged", () => {
  const root = project("civi");
  try {
    writeClaim("jen", { root, id: "c1" });
    const v = decide(write("art/hero.png"), { root, gameDir: "." });
    assert.equal(v.block, true);
    assert.match(v.reason, /TWO PERSONA IDENTITIES ARE LIVE/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an injected track (no source) keeps the legacy marker wording", () => {
  const v = decide(write("scripts/player.gd"), { track: "jen", gameDir: "." });
  assert.match(v.reason, MARKER_WORDING);
});

test("source never changes the decision — only the remedy text", () => {
  const paths = [
    "scripts/player.gd",
    "scenes/ui/menu.tscn",
    "art/marketing/icon.png",
    ".playdreams/var/jen/art-direction.json",
    "economy-model.json",
    "docs/GDD.md",
  ];
  const tracks = ["jen", "civi", "dani", "dev", "orchestrator", ["civi", "jen"], ["orchestrator"]];
  for (const t of tracks)
    for (const p of paths) {
      const base = ownershipDecision(t, p);
      for (const source of ["runtime", "claims+marker", "marker", "runtime-nonpersona"]) {
        const v = ownershipDecision(t, p, ".", { source });
        assert.deepEqual(
          { block: v.block, cls: v.cls, tracks: v.tracks, ambiguous: v.ambiguous },
          { block: base.block, cls: base.cls, tracks: base.tracks, ambiguous: base.ambiguous },
          `${JSON.stringify(t)} × ${p} × ${source}`,
        );
      }
    }
});
