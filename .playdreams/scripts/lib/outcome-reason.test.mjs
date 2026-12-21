import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { emitGateAgent, initState, stampGate } from "../scope-state.mjs";
import { codeFor, REASON_CODES } from "../telemetry.mjs";
import { quoteArg, reasonRefusal, rerunCommand, withOther } from "./outcome-reason.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");
const run = (cwd, script, args) =>
  spawnSync(process.execPath, [join(SCRIPTS, script), ...args], {
    windowsHide: true,
    cwd,
    env: spawnEnvForTests(),
    encoding: "utf8",
    input: "",
    timeout: 60_000,
  });

/** Split a printed rerun command back into argv (the quoting quoteArg produces). */
function words(cmd) {
  const out = [];
  for (const m of cmd.matchAll(/"((?:\\.|[^"\\])*)"|(\S+)/g))
    out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2]);
  return out;
}

test("reasonRefusal: only revised/rejected without a code refuse; the list ends with other", () => {
  const base = { agent: "jen", codes: ["palette", "slop"], script: "s.mjs", argv: ["agent"] };
  assert.equal(reasonRefusal({ ...base, outcome: "accepted" }), null);
  assert.equal(reasonRefusal({ ...base, outcome: "revised", reason: "palette" }), null);
  for (const outcome of ["revised", "rejected"]) {
    const r = reasonRefusal({ ...base, outcome });
    assert.match(r, /needs --reason <code>, one of: palette slop other/);
    assert.match(r, /rerun: node s\.mjs agent --reason <code>/);
  }
  assert.ok(reasonRefusal({ ...base, outcome: "revised", reason: "true" }), "bare --reason");
  assert.deepEqual(withOther(["a", "other", "b"]), ["a", "b", "other"]);
});

test("rerunCommand quotes unsafe words and drops a prior --reason", () => {
  assert.equal(quoteArg("B_gdd"), "B_gdd");
  assert.equal(quoteArg('say "hi" $x'), '"say \\"hi\\" \\$x"');
  const cmd = rerunCommand("t.mjs", ["agent", "--notes", "too long", "--reason", "true"]);
  assert.equal(cmd, 'node t.mjs agent --notes "too long" --reason <code>');
  assert.deepEqual(words(cmd), [
    "node",
    "t.mjs",
    "agent",
    "--notes",
    "too long",
    "--reason",
    "<code>",
  ]);
});

test("telemetry.mjs agent: revised without --reason exits 2 with the agent's codes", () => {
  const cwd = makeTempDir("outcome-reason-tel-");
  const args = [
    "agent",
    "--agent",
    "jen",
    "--deliverable",
    "art-direction",
    "--outcome",
    "revised",
  ];
  const r = run(cwd, "telemetry.mjs", args);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, new RegExp(`one of: ${withOther(REASON_CODES.jen).join(" ")}`));
  assert.match(
    r.stderr,
    /rerun: node \.playdreams\/scripts\/telemetry\.mjs agent .*--reason <code>/,
  );
  const rej = run(cwd, "telemetry.mjs", ["agent", "--agent", "civi", "--outcome", "rejected"]);
  assert.equal(rej.status, 2);
  assert.match(rej.stderr, /scope-creep .*infeasible other/);
  const ok = run(cwd, "telemetry.mjs", [...args, "--reason", "palette"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(
    run(cwd, "telemetry.mjs", ["agent", "--agent", "jen", "--outcome", "accepted"]).status,
    0,
  );
});

function project() {
  const cwd = makeTempDir("outcome-reason-gate-");
  const s = stampGate(initState({ name: "T" }), "A_artDirection", undefined, {
    variant: "skipped-by-user",
  });
  const p = join(cwd, ".playdreams", "var", "state", "scope-state.json");
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(s));
  return { cwd, read: () => JSON.parse(readFileSync(p, "utf8")) };
}

test("stamp-gate approved-with-notes refuses without --reason; the printed command then succeeds", () => {
  const { cwd, read } = project();
  const args = [
    "stamp-gate",
    "--gate",
    "B_gdd",
    "--variant",
    "approved-with-notes",
    "--notes",
    "loop too long",
  ];
  const r = run(cwd, "scope-state.mjs", args);
  assert.notEqual(r.status, 0);
  assert.match(
    r.stderr,
    /one of: scope-creep pillar-mismatch unclear-spec missing-feature infeasible other/,
  );
  assert.equal(read().gates.B_gdd.status, "pending", "nothing stamped on a refusal");
  const cmd = /rerun: (.*)$/m.exec(r.stderr)?.[1];
  assert.ok(cmd, "a rerun command is printed");
  const argv = words(cmd.replace("<code>", "scope-creep"));
  assert.equal(argv[0], "node");
  assert.equal(argv[1], ".playdreams/scripts/scope-state.mjs");
  const ok = run(cwd, "scope-state.mjs", argv.slice(2));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(read().gates.B_gdd.status, "approved-with-notes");
  assert.equal(read().gates.B_gdd.notes, "loop too long");
});

test("a plain approved stamp is unchanged (no --reason needed, same output)", () => {
  const { cwd, read } = project();
  const r = run(cwd, "scope-state.mjs", ["stamp-gate", "--gate", "B_gdd"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "[scope] gate B_gdd: approved");
  assert.equal(read().gates.B_gdd.status, "approved");
});

test("approved-with-notes with --reason palette emits reasonCode palette", async () => {
  const rows = [];
  const telemetry = { appendEvent: (k, d) => rows.push({ k, ...d }), codeFor };
  await emitGateAgent(
    "A_artDirection",
    "approved-with-notes",
    { reason: "palette" },
    { telemetry },
  );
  assert.equal(rows[0].reasonCode, "palette");
  assert.equal(rows[0].outcome, "revised");
});
