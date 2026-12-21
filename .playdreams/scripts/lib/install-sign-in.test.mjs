// The install's trial step: no sign-in, no question, no network. A plain install writes nothing;
// --no-trial (and its old name --no-sign-in) records no_trial: true in the key file, keeping what
// the file already holds, and ensureTrial then mints nothing.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { installTrialStep, noTrialRequested, TRIAL_LINE } from "./install-sign-in.mjs";
import { readKeyFile } from "./pd-key-file.mjs";
import { ensureTrial, trialDisabled } from "./pd-key-trial.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const keyFileIn = () => join(makeTempDir("trial-step-"), ".playdreams", "auth", "pd-key.json");
const okRun = () => ({ status: 0 });

test("the trial line is the plan's exact sentence", () => {
  assert.equal(
    TRIAL_LINE,
    "PlayDreams services start on a free 7-day trial. Sign in any time with Google or GitHub: the Keys page or say 'sign me in'.",
  );
});

test("noTrialRequested: --no-trial, and --no-sign-in as its alias", () => {
  assert.equal(noTrialRequested(["x", "--no-trial"]), true);
  assert.equal(noTrialRequested(["x", "--no-sign-in"]), true);
  assert.equal(noTrialRequested(["x", "--no-tools"]), false);
});

test("a plain install writes no key file and asks nothing", () => {
  const keyFile = keyFileIn();
  assert.deepEqual(installTrialStep({ argv: ["t"], keyFile, run: okRun }), { status: "trial" });
  assert.equal(existsSync(keyFile), false);
});

for (const flag of ["--no-trial", "--no-sign-in"]) {
  test(`${flag} writes no_trial: true and keeps the file's other fields`, async () => {
    const keyFile = keyFileIn();
    mkdirSync(dirname(keyFile), { recursive: true });
    writeFileSync(keyFile, JSON.stringify({ install_id: "a".repeat(32) }));
    assert.deepEqual(installTrialStep({ argv: ["t", flag], keyFile, run: okRun }), {
      status: "no-trial",
    });
    const kf = readKeyFile(keyFile);
    assert.equal(kf.no_trial, true);
    assert.equal(kf.install_id, "a".repeat(32));
    assert.equal(trialDisabled({ env: {}, keyFile }), true);
    const fetchFn = () => assert.fail("no request when the trial is off");
    assert.deepEqual(await ensureTrial({ keyFile, env: {}, fetchFn, run: okRun }), {
      ok: false,
      reason: "trial-off",
    });
  });
}

test("a dry run writes nothing, even with --no-trial", () => {
  const keyFile = keyFileIn();
  assert.deepEqual(installTrialStep({ argv: ["--no-trial"], keyFile, dryRun: true }), {
    status: "dry-run",
  });
  assert.equal(existsSync(keyFile), false);
});

test("a failed write is a warning, never a throw", () => {
  const keyFile = keyFileIn();
  mkdirSync(keyFile, { recursive: true }); // a directory where the file should be
  const r = installTrialStep({ argv: ["--no-trial"], keyFile, run: okRun });
  assert.equal(r.status, "no-trial");
  assert.match(r.warning, /could not record --no-trial/);
});
