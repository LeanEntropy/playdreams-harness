import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { actorFromReport, fitChecks, main, minimums, parseFixture } from "./fit-check.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const actor = { height: 1.7, width: 0.5, depth: 0.3, lying: 1.78, seated: 1.3 };

test("a fixture is kind name=AxB; dimensions are metres", () => {
  assert.deepEqual(parseFixture("door", "cabin=1.65x0.7"), {
    kind: "door",
    name: "cabin",
    a: 1.65,
    b: 0.7,
  });
  assert.deepEqual(parseFixture("bed", "2x0.9"), { kind: "bed", name: "bed", a: 2, b: 0.9 });
  assert.throws(() => parseFixture("bed", "long"), /AxB/);
  assert.throws(() => parseFixture("bed", "0x1"), /positive/);
});

test("door and bed fail with the shortfall and the minimum that would fit", () => {
  const r = fitChecks(
    actor,
    [parseFixture("door", "cabin=1.65x0.7"), parseFixture("bed", "1.6x0.8")],
    0.1,
  );
  assert.equal(r[0].ok, false);
  assert.match(r[0].reason, /opening 1\.65 m high, needs 1\.8 m/);
  assert.equal(r[1].ok, false);
  assert.match(r[1].reason, /1\.6 m long, needs 1\.88 m/);
  assert.deepEqual(r[1].min, { a: 1.88, b: 0.6 });
});

test("the lying length defaults to the standing height; headroom checks standing or seated", () => {
  const plain = { height: 1.7, width: 0.5, depth: 0.3 };
  assert.equal(fitChecks(plain, [parseFixture("bed", "1.8x0.6")], 0.1)[0].ok, true);
  const [stand, sit] = fitChecks(
    actor,
    [parseFixture("headroom", "roof=1.75"), parseFixture("seat-headroom", "boat=1.45")],
    0.1,
  );
  assert.equal(stand.ok, false);
  assert.equal(sit.ok, true);
});

test("minimums for every kind, so a size can be decided before anything is built", () => {
  const m = minimums(actor, 0.1);
  assert.deepEqual(m.door, { a: 1.8, b: 0.6 });
  assert.deepEqual(m.bed, { a: 1.88, b: 0.6 });
  assert.equal(m.headroom.a, 1.8);
  assert.equal(m["seat-headroom"].a, 1.4);
});

test("the actor comes from a blender-glb report (the cleaned 'after' bounds win)", () => {
  const a = actorFromReport({
    before: { height: 3.4, width: 1, depth: 1 },
    after: { height: 1.7, width: 0.5, depth: 0.3 },
  });
  assert.deepEqual(a, { height: 1.7, width: 0.5, depth: 0.3 });
  assert.equal(actorFromReport({ before: { height: 1.8, width: 0.4, depth: 0.2 } }).height, 1.8);
  assert.equal(actorFromReport({}), null);
});

test("CLI: exit 1 on a misfit, 0 on a fit, 1 on bad input; --actor-from reads a report", () => {
  assert.equal(main(["--actor", "1.7,0.5,0.3", "--door", "1.65x0.7"]), 1);
  assert.equal(main(["--actor", "1.7,0.5,0.3", "--door", "1.9x0.7"]), 0);
  assert.equal(main(["--door", "1.9x0.7"]), 1);
  assert.equal(main(["--actor", "tall", "--door", "1.9x0.7"]), 1);
  assert.equal(main(["--actor", "1.7,0.5,0.3", "--clearance", "-1", "--door", "2x1"]), 1);
  assert.equal(main(["--actor", "1.7,0.5,0.3", "--suggest"]), 0);
  const dir = makeTempDir("pd-fit-");
  const rep = join(dir, "r.json");
  writeFileSync(rep, JSON.stringify({ after: { height: 1.7, width: 0.5, depth: 0.3 } }));
  assert.equal(main(["--actor-from", rep, "--bed", "1.6x0.8", "--lying", "1.78"]), 1);
});
