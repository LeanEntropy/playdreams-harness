import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { checkContract, parseContract } from "./play-contract-check.mjs";

const SCRIPT = fileURLToPath(new URL("./play-contract-check.mjs", import.meta.url));

const GOOD = `# Raft Rush

## Pitch

A raft on a river.

## Play contract

- **Promise:** You are a river pilot threading a raft through rapids at dusk.
- **Player verb:** Steer the raft left and right around rocks with the arrow keys.
- **Pressure:** Rocks and whirlpools drain hull points; zero hull sinks the raft.
- **Recovery:** On a sink the raft respawns at the last buoy and hull resets to 3.
- **Proof:** Press \`ArrowLeft\` at the first rock → \`buoysPassed\` = 1; steering right into it → \`hull\` = 2; no input for 10 s → \`buoysPassed\` stays 0.

## Core loop

Steer, pass buoys.
`;

const codes = (r) => r.findings.map((f) => `${f.field ?? "-"}:${f.code}`).sort();

test("a concrete five-line contract reads clean", () => {
  const r = checkContract(GOOD);
  assert.equal(r.status, "clean", JSON.stringify(r.findings));
  assert.equal(Object.keys(r.contract).length, 5);
  assert.match(r.contract.verb, /arrow keys/);
});

test("the block stops at the next heading of the same depth", () => {
  const c = parseContract(`${GOOD}\n- **Promise:** a second promise that must not be read\n`);
  assert.match(c.promise, /river pilot/);
});

test("missing brief is absent, missing section is advisory", () => {
  assert.equal(checkContract(null).status, "absent");
  const r = checkContract("# Game\n\n## Pitch\n\nA game.\n");
  assert.deepEqual(codes(r), ["-:section-missing"]);
});

test("boilerplate and placeholder lines are flagged, not passed for presence", () => {
  const r = checkContract(`## Play contract
- Promise: TBD
- Player verb: <the verb>
- Pressure: things
- Recovery: ...
- Proof:
`);
  assert.deepEqual(codes(r), [
    "pressure:too-short",
    "promise:boilerplate",
    "proof:boilerplate",
    "recovery:boilerplate",
    "verb:boilerplate",
  ]);
  assert.equal(r.status, "advisory");
});

test("a missing line is named", () => {
  const r = checkContract(GOOD.replace(/- \*\*Pressure:.*\n/, ""));
  assert.deepEqual(codes(r), ["pressure:line-missing"]);
});

test("Recovery that never says what resets is advisory", () => {
  const r = checkContract(
    GOOD.replace(
      /- \*\*Recovery:.*\n/,
      "- **Recovery:** The player just tries the river again later.\n",
    ),
  );
  assert.deepEqual(codes(r), ["recovery:no-reset"]);
});

test("Proof without an input, an expected value or an idle control is advisory per gap", () => {
  const r = checkContract(
    GOOD.replace(/- \*\*Proof:.*\n/, "- **Proof:** The game feels responsive and fun to play.\n"),
  );
  assert.deepEqual(codes(r), [
    "proof:no-expected-outcome",
    "proof:no-idle-control",
    "proof:no-input",
  ]);
  const noIdle = checkContract(
    GOOD.replace(
      /- \*\*Proof:.*\n/,
      "- **Proof:** Press `Space` at the gate → `score` = 1 every time.\n",
    ),
  );
  assert.deepEqual(codes(noIdle), ["proof:no-idle-control"]);
});

test("label variants parse: plain colon, em dash, numbered list", () => {
  const c = parseContract(`### Play Contract
1. Promise — you are a river pilot at dusk
2. Player verb: steer the raft with arrows
`);
  assert.match(c.promise, /river pilot/);
  assert.match(c.verb, /steer/);
});

test("CLI is advisory: exit 0 with findings JSON even when the section is missing", () => {
  const root = makeTempDir("play-contract-");
  const out = JSON.parse(
    execFileSync(process.execPath, [SCRIPT, "--root", root], {
      encoding: "utf8",
      windowsHide: true,
      env: spawnEnvForTests(),
    }),
  );
  assert.equal(out.status, "absent");
  assert.equal(out.advisory, true);
  writeFileSync(join(root, "brief.md"), "# G\n");
  const out2 = JSON.parse(
    execFileSync(process.execPath, [SCRIPT, "--root", root, "--brief", "brief.md"], {
      encoding: "utf8",
      windowsHide: true,
      env: spawnEnvForTests(),
    }),
  );
  assert.equal(out2.findings[0].code, "section-missing");
});
