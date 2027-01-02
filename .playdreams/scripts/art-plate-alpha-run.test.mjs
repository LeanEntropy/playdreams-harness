import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "./art-plate-alpha-run.mjs";

test("parseArgs requires the four inputs and defaults minFrames", () => {
  const a = parseArgs(["--plate", "p", "--mask", "m", "--sidecar", "s", "--exposure", "e"]);
  assert.deepEqual(a, { minFrames: 1, plate: "p", mask: "m", sidecar: "s", exposure: "e" });
});

test("parseArgs names the first missing input", () => {
  assert.throws(() => parseArgs(["--plate", "p"]), /need --mask/);
  assert.throws(() => parseArgs(["--plate", "p", "--mask", "m"]), /need --sidecar/);
});

test("parseArgs rejects an unknown flag rather than ignoring it", () => {
  assert.throws(() => parseArgs(["--bogus", "1"]), /unknown flag/);
});

test("parseArgs rejects a flag with no value", () => {
  assert.throws(() => parseArgs(["--plate", "--mask"]), /--plate needs a value/);
});

test("parseArgs rejects a bare positional argument", () => {
  assert.throws(() => parseArgs(["plate.png"]), /unexpected argument/);
});

test("minFrames is parsed as a number, not a string", () => {
  const a = parseArgs([
    "--plate",
    "p",
    "--mask",
    "m",
    "--sidecar",
    "s",
    "--exposure",
    "e",
    "--minFrames",
    "5",
  ]);
  assert.equal(a.minFrames, 5);
});
