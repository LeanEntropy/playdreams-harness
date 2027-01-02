import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureProject } from "./lib/reference-stage-fixture.mjs";
import { requireStage, STAGES, stageSatisfied, stageStatus } from "./reference-stage-order.mjs";

test("STAGES is the single ordered definition", () => {
  assert.deepEqual(STAGES, [
    "intake",
    "evidence",
    "design",
    "implementation-authorized",
    "implementation",
    "runtime-evidence",
    "freshness",
    "feature-complete",
    "route-complete",
  ]);
});

test("stages are satisfied in order and the first unmet one names itself; later ones are blocked by it", () => {
  for (const [i, stage] of STAGES.entries()) {
    const ctx = fixtureProject(stage);
    const s = stageStatus(ctx);
    assert.deepEqual(s.satisfied, STAGES.slice(0, i + 1), `advanced to ${stage}`);
    const next = STAGES[i + 1];
    if (next) {
      assert.equal(s.unmet[0].stage, next);
      assert.match(s.unmet[0].remedy, /./, "an unmet stage always carries a remedy");
      for (const later of s.unmet.slice(1))
        assert.match(later.why, new RegExp(`blocked by ${next}`));
      assert.equal(requireStage(next, ctx)?.stage, next);
    }
    assert.equal(stageSatisfied(stage, ctx), true);
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("a source change after runtime evidence rolls freshness back and blocks feature completion", () => {
  const ctx = fixtureProject("feature-complete");
  assert.equal(requireStage("feature-complete", ctx), null);
  writeFileSync(join(ctx.root, "Game/main.gd"), "extends Node2D # edited after the evidence\n");
  const r = requireStage("feature-complete", ctx);
  assert.equal(r.stage, "freshness");
  assert.match(r.remedy, /re-run/);
  rmSync(ctx.root, { recursive: true, force: true });
});

test("an out-of-order attempt at every stage is refused naming the unmet stage", () => {
  const ctx = fixtureProject("intake");
  for (const stage of STAGES.slice(1))
    assert.equal(requireStage(stage, ctx).stage, "evidence", stage);
  rmSync(ctx.root, { recursive: true, force: true });
});

// ── terra I2: runtime-evidence must reject FAKE records, and freshness rejects an absent revision ──
test("stub/failing runtime records do NOT satisfy runtime-evidence; absent provenance is not fresh", () => {
  const ctx = fixtureProject("feature-complete");
  // Overwrite the passing records with hand-stubbed junk: present objects, but ok:false / empty.
  const junk = {
    smoke: { ok: false, provenance: { revision: "x" } },
    tests: { ok: false, provenance: { revision: "x" } },
    capture: { provenance: { revision: "x" } },
    playerDriven: { ok: false, provenance: { revision: "x" } },
    artWired: { ok: false, provenance: { revision: "x" } },
  };
  writeFileSync(join(ctx.root, ".playdreams/var/state/feature-verify.json"), JSON.stringify(junk));
  const u = requireStage("runtime-evidence", ctx);
  assert.equal(
    u.stage,
    "runtime-evidence",
    "a build with failing records has NOT produced runtime evidence",
  );
  assert.match(u.why, /not real evidence/);
  rmSync(ctx.root, { recursive: true, force: true });

  // Valid records but with NO provenance stamp => freshness is unmet (absent != fresh).
  const ctx2 = fixtureProject("feature-complete");
  const fv = JSON.parse(
    readFileSync(join(ctx2.root, ".playdreams/var/state/feature-verify.json"), "utf8"),
  );
  for (const k of Object.keys(fv)) fv[k].provenance = undefined;
  writeFileSync(join(ctx2.root, ".playdreams/var/state/feature-verify.json"), JSON.stringify(fv));
  assert.equal(
    requireStage("feature-complete", ctx2).stage,
    "freshness",
    "no provenance => not fresh",
  );
  rmSync(ctx2.root, { recursive: true, force: true });
});
