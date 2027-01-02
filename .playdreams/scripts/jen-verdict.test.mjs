import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { artVerdictDecision } from "../hooks/art-verdict-gate.mjs";
import { stampFreshness, verifyPathFor, writeVerifyRecord } from "./feature-verify-record.mjs";
import { recordJenVerdict, scopeSatisfies } from "./jen-verdict.mjs";
import { colourPng } from "./lib/reference-stage-fixture.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { parseNumber } from "./lib/verdict-numbers.mjs";
import { uiDigest } from "./ui-digest.mjs";
import { EXIT } from "./verdict.mjs";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "jen-verdict.mjs");

// A godot project (gameDir ".") with one Jen-class UI scene, one dev script and a recorded capture.
function project({ capture = true } = {}) {
  const root = makeTempDir("pd-jenv-");
  const w = (rel, body) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  };
  w(".playdreams/config.json", JSON.stringify({ engine: "godot", gameDir: "." }));
  w(".playdreams/var/state/scope-state.json", JSON.stringify({ feature: { id: "F-1" } }));
  w("project.godot", "[application]\n");
  w("scenes/ui/menu.tscn", "[gd_scene]\n");
  w("scripts/player.gd", "extends Node\n");
  w("shots/cap.png", colourPng(1));
  const png = path.join(root, "shots", "cap.png");
  if (capture)
    writeVerifyRecord("capture", stampFreshness({ pngPath: png }, { root, pngPath: png }), {
      root,
    });
  return { root, png, w };
}
const readArt = (root) => JSON.parse(readFileSync(verifyPathFor(root), "utf8")).art;

test("a missing PNG is UNVERIFIABLE and writes no art record", () => {
  const { root } = project();
  const v = recordJenVerdict({ verdict: "accepted", png: path.join(root, "nope.png"), root });
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /cannot be read/);
  assert.equal(readArt(root), undefined);
});

test("a non-PNG file and an absent capture record are both UNVERIFIABLE", () => {
  const { root, w } = project();
  w("shots/fake.png", "not a png");
  const v = recordJenVerdict({ verdict: "accepted", png: path.join(root, "shots/fake.png"), root });
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /not a PNG/);
  const bare = project({ capture: false });
  const v2 = recordJenVerdict({ verdict: "accepted", png: bare.png, root: bare.root });
  assert.equal(v2.status, "unverifiable");
  assert.match(v2.reason, /no capture record/);
});

test("a PNG that is not the latest capture's pngPath is refused (fail), nothing written", () => {
  const { root, w } = project();
  w("shots/other.png", colourPng(2));
  const v = recordJenVerdict({
    verdict: "accepted",
    png: path.join(root, "shots/other.png"),
    root,
  });
  assert.equal(v.status, "fail");
  assert.match(v.reason, /not the latest capture/);
  assert.equal(readArt(root), undefined);
});

test("a capture swapped after it was recorded (pngSha256 mismatch) is refused", () => {
  const { root, png } = project();
  writeFileSync(png, colourPng(3)); // same path, different bytes
  const v = recordJenVerdict({ verdict: "accepted", png, root });
  assert.equal(v.status, "fail");
  assert.match(v.reason, /pngSha256/);
});

test("a capture record without a well-formed pngSha256 is UNVERIFIABLE (re-capture), nothing written", () => {
  for (const sha of [undefined, "abc", "Z".repeat(64)]) {
    const { root, png } = project({ capture: false });
    const provenance = sha === undefined ? undefined : { pngSha256: sha };
    writeVerifyRecord("capture", { pngPath: png, ...(provenance ? { provenance } : {}) }, { root });
    const v = recordJenVerdict({ verdict: "accepted", png, root });
    assert.equal(v.status, "unverifiable", String(sha));
    assert.match(v.reason, /pngSha256/);
    assert.equal(readArt(root), undefined);
  }
});

test("accepted writes the art record with the uiDigest, stamped like capture; smoke etc survive", () => {
  const { root, png } = project();
  writeVerifyRecord("smoke", { ok: true }, { root });
  const now = () => new Date("2026-10-16T10:00:00.000Z");
  const v = recordJenVerdict({ verdict: "accepted", png, root, now });
  assert.equal(v.status, "pass", v.reason);
  const art = readArt(root);
  assert.equal(art.verdict, "accepted");
  assert.equal(art.reviewer, "jen");
  assert.equal(art.featureId, "F-1", "feature id read from the ledger when --feature is absent");
  assert.equal(art.pngPath, png);
  assert.equal(art.at, "2026-10-16T10:00:00.000Z");
  assert.equal(art.ranAt, "2026-10-16T10:00:00.000Z");
  assert.equal(art.uiDigest, uiDigest(root).uiDigest);
  assert.equal(art.policy, uiDigest(root).policy, "the enumeration policy travels with the record");
  assert.equal(art.uiFiles, 1, "only scenes/ui/menu.tscn is Jen-class");
  assert.equal(typeof art.provenance?.revision, "string", "same provenance path as capture");
  assert.equal(art.provenance.pngSha256.length, 64);
  const all = JSON.parse(readFileSync(verifyPathFor(root), "utf8"));
  assert.deepEqual(Object.keys(all).sort(), ["art", "capture", "smoke"]);
});

test("rejected is recorded but exits as a fail; --feature overrides the ledger id", () => {
  const { root, png } = project();
  const v = recordJenVerdict({ verdict: "rejected", png, root, feature: "F-9" });
  assert.equal(v.status, "fail");
  assert.match(v.reason, /REJECTED/);
  assert.equal(readArt(root).verdict, "rejected");
  assert.equal(readArt(root).featureId, "F-9");
  assert.equal(recordJenVerdict({ verdict: "maybe", png, root }).status, "fail");
});

test("2.2: a rejection is verdict-no (exit 1); a usage error stays an untagged exit 1", () => {
  const { root, png } = project();
  const v = recordJenVerdict({ verdict: "rejected", png, root });
  assert.equal(v.outcome, "verdict-no");
  assert.equal(v.outcomeReason, "rejected");
  assert.equal(recordJenVerdict({ verdict: "maybe", png, root }).outcome, undefined);
  assert.equal(recordJenVerdict({ verdict: "accepted", png, root }).outcome, undefined);
  let code = 0;
  try {
    execFileSync(process.execPath, [CLI, "--verdict", "rejected", "--png", png, "--root", root], {
      windowsHide: true,
      env: spawnEnvForTests(),
      stdio: "pipe",
    });
  } catch (e) {
    code = e.status;
  }
  assert.equal(code, 1, "verdict-no keeps the exit 1 every caller already treats as non-zero");
});

test("CLI: exit codes follow verdict.mjs EXIT (missing PNG = 2, accepted = 0)", () => {
  const { root, png } = project();
  const run = (args) => {
    try {
      execFileSync(process.execPath, [CLI, ...args, "--root", root], {
        windowsHide: true,
        env: spawnEnvForTests(),
        stdio: "pipe",
      });
      return 0;
    } catch (e) {
      return e.status;
    }
  };
  assert.equal(
    run(["--verdict", "accepted", "--png", path.join(root, "x.png")]),
    EXIT.unverifiable,
  );
  assert.equal(run(["--verdict", "accepted", "--png", png]), EXIT.pass);
  assert.equal(readArt(root).verdict, "accepted");
  assert.equal(run(["--verdict", "accepted", "--png", png, "--scope", "still"]), EXIT.pass);
  assert.equal(readArt(root).scope, "still", "the CLI passes --scope through");
});

test("--scope is recorded when given, omitted when not, and refused when unknown", () => {
  const { root, png } = project();
  assert.equal(recordJenVerdict({ verdict: "accepted", png, root }).status, "pass");
  assert.equal("scope" in readArt(root), false, "unscoped stays unscoped (legacy meaning)");
  assert.equal(recordJenVerdict({ verdict: "accepted", png, root, scope: "cycle" }).status, "pass");
  assert.equal(readArt(root).scope, "cycle");
  const bad = recordJenVerdict({ verdict: "accepted", png, root, scope: "frame" });
  assert.equal(bad.status, "fail");
  assert.match(bad.reason, /--scope must be still\|cycle\|scene/);
  assert.equal(readArt(root).scope, "cycle", "a refused scope writes nothing");
});

test("scopes never stand in for each other; an unscoped record satisfies any", () => {
  assert.equal(scopeSatisfies("still", "cycle"), false);
  assert.equal(scopeSatisfies("still", "scene"), false);
  assert.equal(scopeSatisfies("cycle", "scene"), false);
  assert.equal(scopeSatisfies("scene", "still"), false);
  assert.equal(scopeSatisfies("cycle", "cycle"), true);
  assert.equal(scopeSatisfies(undefined, "scene"), true);
});

test("the art gate refuses an accepted still/cycle-scoped record; scene or unscoped passes", () => {
  const baseline = { policy: "p1", uiDigest: "a".repeat(64), files: {} };
  const current = { policy: "p1", uiDigest: "b".repeat(64), files: {} };
  const rec = (scope) => ({
    verdict: "accepted",
    reviewer: "jen",
    featureId: "F-1",
    policy: "p1",
    uiDigest: current.uiDigest,
    ...(scope ? { scope } : {}),
  });
  for (const scope of ["still", "cycle"]) {
    const d = artVerdictDecision({ featureId: "F-1", baseline, current, rec: rec(scope) });
    assert.equal(d?.decision, "block", scope);
    assert.match(d.reason, new RegExp(`scoped "${scope}"`));
  }
  for (const scope of ["scene", undefined])
    assert.equal(
      artVerdictDecision({ featureId: "F-1", baseline, current, rec: rec(scope) }),
      null,
    );
});

test("A32: accepting a screen declared in cta-map.json runs the CTA contrast check first", () => {
  const { root, png, w } = project();
  // colourPng is one flat colour: a declared CTA there has no contrast with its backdrop.
  w(".playdreams/var/jen/cta-map.json", JSON.stringify({ cap: { cta: "0,0,2,2" } }));
  const run = (v) => {
    try {
      execFileSync(process.execPath, [CLI, "--verdict", v, "--png", png, "--root", root], {
        windowsHide: true,
        env: spawnEnvForTests(),
        stdio: "pipe",
      });
      return { status: 0, err: "" };
    } catch (e) {
      return { status: e.status, err: String(e.stderr) };
    }
  };
  const a = run("accepted");
  assert.equal(a.status, EXIT.fail);
  assert.match(a.err, /CTA contrast.*blends into this screen's backdrop/);
  assert.equal(readArt(root), undefined, "a refused accept writes no art record");
  const r = run("rejected");
  assert.match(r.err, /REJECTED/, "a rejection is never blocked by the check");
});

// Task 6.1 (agent base/role-layer plan 10.2): an in-flight verdict carries Jen's live revision.
test("a rejected verdict records Jen's live revision (revSource live); no agent file is unknown", () => {
  const { root, png, w } = project();
  const r = { role: "1".repeat(12), base: "2".repeat(12), deps: "3".repeat(12) };
  w(
    ".agents/skills/jen/role.md",
    `---\nname: jen\n---\n<!-- GENERATED from .playdreams/personas/jen/agent.md role=${r.role} base=${r.base} deps=${r.deps} -- do not edit -->\n`,
  );
  recordJenVerdict({ verdict: "rejected", png, root });
  const art = readArt(root);
  assert.equal(art.revSource, "live");
  assert.deepEqual([art.roleRev, art.baseRev, art.depsRev], [r.role, r.base, r.deps]);
  const bare = project();
  recordJenVerdict({ verdict: "rejected", png: bare.png, root: bare.root });
  assert.equal(readArt(bare.root).revSource, "unknown");
  assert.equal(readArt(bare.root).roleRev, undefined);
});

test("--number labels each quoted number measured (with its command) or eyeballed", () => {
  assert.deepEqual(
    parseNumber("saturation delta=-0.12@measured:node jen-color-check.mjs a.png b.png"),
    {
      name: "saturation delta",
      value: "-0.12",
      label: "measured",
      command: "node jen-color-check.mjs a.png b.png",
    },
  );
  assert.equal(parseNumber("contrast = 4.5 @eyeballed").value, "4.5");
  assert.match(parseNumber("gridDelta=0.1@measured").error, /names the command/);
  assert.match(parseNumber("x=1@eyeballed:node a.mjs").error, /no command/);
  assert.match(parseNumber("just a number 0.4").error, /must be/);
  const { root, png } = project();
  const bad = recordJenVerdict({ verdict: "accepted", png, root, numbers: ["x=1"] });
  assert.equal(bad.status, "fail");
  assert.equal(readArt(root), undefined, "a malformed label writes nothing");
  const cmd = "node .playdreams/scripts/jen-value-map.mjs C:\\r.png C:\\c.png";
  const numbers = [`gridDelta=0.04@measured:${cmd}`, "warmth=slightly cool@eyeballed"];
  assert.equal(recordJenVerdict({ verdict: "accepted", png, root, numbers }).status, "pass");
  const nums = readArt(root).numbers;
  assert.equal(`${nums[0].label}/${nums[1].label}`, "measured/eyeballed");
  assert.equal(nums[0].command, cmd);
  recordJenVerdict({ verdict: "accepted", png, root });
  assert.equal(readArt(root).numbers, undefined, "omitted when no number is quoted");
  const args = ["--verdict", "accepted", "--png", png, "--root", root];
  execFileSync(process.execPath, [CLI, ...args, "--number", "v=0.2@eyeballed"], {
    windowsHide: true,
    env: spawnEnvForTests(),
    stdio: "pipe",
  });
  assert.deepEqual(readArt(root).numbers, [{ name: "v", value: "0.2", label: "eyeballed" }]);
});
