// `mobile-release.mjs release`: one signed, checked AAB in builds/android-<versionCode>/. Nothing here
// talks to a store. The upload key stays where the owner keeps it: Gradle gets the three values from
// its environment, they are in no command line and no file, and the checks run on the finished AAB.
import { rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { resolveBundletool } from "../bundletool.mjs";
import { runReleaseGates } from "../export-release-gates.mjs";
import { HARNESS_ROOT } from "../paths.mjs";
import { sha256File } from "../release-verify-core.mjs";
import { lockAndroid } from "./android-lock.mjs";
import { pageSizeReport } from "./android-page-size.mjs";
import { keptVerdict, renderRows, rowProblems } from "./app-rules.mjs";
import { RANK } from "./build-findings.mjs";
import { checkReleaseKey } from "./capacitor-checks.mjs";
import { gradleApp } from "./gradle-run.mjs";
import { moveFolder, openBuild, publishRelease, removeTree } from "./js-release-builds.mjs";
import { ReleaseConfigError, updateRelease } from "./js-release-config.mjs";
import { ask, checkMachine, dropGame, loadMobile, makeSite, STEPS } from "./mobile-build.mjs";
import { offsetFor } from "./mobile-init.mjs";
import { dropLocalNetwork } from "./mobile-live-marks.mjs";
import { installSigning } from "./mobile-signing.mjs";
import { verifyReleaseApp } from "./release-app.mjs";
import { releaseSecrets } from "./release-scan.mjs";
import { firstRelease, knownCodes, nextVersionCode } from "./version-code.mjs";
import { webSecrets } from "./web-secrets.mjs";

const KEY = ["PATH", "USER", "PASSWORD"].map((k) => `GODOT_ANDROID_KEYSTORE_RELEASE_${k}`);
const refuse = (msg) => {
  throw new ReleaseConfigError(msg);
};

function checkKey({ env, warn, run = ask }) {
  const r = checkReleaseKey({ env, run });
  if (r.status === "pass") return;
  (r.status === "fail" ? refuse : warn)(`${r.text}${r.fix ? `: ${r.fix}` : ""}`);
}

async function checkBundletool({ env, warn }) {
  const r = await resolveBundletool(env);
  if (!r.ok)
    warn(`the app will not be checked completely, because bundletool is missing: ${r.reason}`);
}

/** The steps that run outside programs. Tests replace them. */
export const RELEASE_STEPS = {
  ...STEPS,
  gradle: gradleApp,
  verify: verifyReleaseApp,
  key: checkKey,
  bundletool: checkBundletool,
  gates: runReleaseGates,
};

/** What Gradle needs beside the project: the key, the version code, and who checks the result. */
function gradleVars(env, code) {
  const key = Object.fromEntries(KEY.map((k) => [k, env[k]]));
  key[KEY[0]] = resolve(key[KEY[0]]); // Gradle would look for a relative path in the project
  const ours = { PLAYDREAMS_HARNESS: HARNESS_ROOT, PLAYDREAMS_NODE: process.execPath };
  return { ...key, ...ours, PLAYDREAMS_VERSION_CODE: String(code) };
}

/**
 * → { verdict, folder, file, code, findings }. What the checks found goes with the app as warnings, and
 * into its record, which every store upload reads.
 */
export async function buildRelease({
  root,
  id,
  dir,
  env,
  lastVersionCode,
  now = Date.now,
  say = () => {},
  warn = () => {},
  steps = RELEASE_STEPS,
  machine = checkMachine,
}) {
  const { config, home, sourceDir, mobile, major, version } = loadMobile(root, id, { dir, warn });
  machine({ major, env, warn });
  steps.key({ env, warn });
  await steps.bundletool({ env, warn });
  const least = offsetFor(lastVersionCode, now); // refuses a wrong number before anything changes

  const secrets = webSecrets({ root, sourceDir, mobile, platform: "android", warn });
  const unlock = lockAndroid(home, { say });
  let tmp;
  let tools;
  let passed = false;
  try {
    installSigning(mobile, { say, warn });
    let own = config.mobile;
    const save = (change) => {
      own = updateRelease(root, id, (c) => ({ ...c, mobile: { ...c.mobile, ...change } }), {
        dir,
      }).mobile;
    };
    const { appId } = own;
    const known = knownCodes({ root, home, mobile: own });
    const raised = least > own.versionCodeOffset;
    const offset = raised ? least : own.versionCodeOffset;
    const code = nextVersionCode({ offset, ...known, now, warn });
    if (!Math.max(known.made, known.published)) say(firstRelease({ code, appId }));
    if (raised) save({ versionCodeOffset: least });

    ({ tmp } = openBuild(home));
    say(`building ${config.source}, version ${config.version}, version code ${code}`);
    const from = { root, sourceDir, config, tmp, steps, secrets, warn };
    const { site, env: found, files } = makeSite(from);
    removeTree(join(mobile, "www"));
    moveFolder(site, join(mobile, "www"));
    tools = { env: found.env, scrub: found.scrub };
    dropLocalNetwork(mobile);
    steps.sync({ mobile, ...tools }); // also takes out what a killed live run left
    const file = join(tmp, `${id}-${config.version}-${code}.aab`);
    const log = join(tmp, "gradle.log");
    say("building and signing the Android app. This takes several minutes");
    const made = { task: "bundleRelease", type: ".aab", to: file, log };
    const vars = gradleVars(env, code);
    steps.gradle({ android: join(mobile, "android"), ...made, ...tools, vars, keep: KEY });
    rmSync(log, { force: true });
    secrets.app(file, { into: join(home, "builds") });

    const checked = await steps.verify({
      file,
      appId: own.appId,
      version: config.version,
      code,
      files,
      env,
      secrets: releaseSecrets(found),
    });
    say(`checking the finished app:\n${renderRows(checked)}`);
    const sha256 = sha256File(file);
    const kept = join(home, "builds", `android-${code}`);
    const gates = await steps.gates(file, mobile, {
      track: "internal",
      artifactPath: join(kept, basename(file)),
      recordOpts: { root },
      log: (m) => say(String(m).replace("[export-android] ", "")),
    });
    const all = [...rowProblems(checked.rows), ...(gates.findings ?? [])];
    const pages = pageSizeReport(file, "capacitor");
    if (pages.warning) all.push({ rank: RANK.ship, text: pages.warning });
    if (pages.note) say(pages.note);
    const findings = [...new Set(all.sort((a, b) => a.rank - b.rank).map((f) => f.text))];
    if (!gates.pass && !findings.length) findings.push(gates.reason);
    for (const text of findings) warn(text);
    const record = {
      schema: 1,
      id,
      variant: "release",
      version: config.version,
      versionCode: code,
      capacitor: version,
      file: basename(file),
      sha256,
      checks: checked.rows,
      findings,
      files,
    };
    writeFileSync(join(tmp, "verdict.json"), `${JSON.stringify(record, null, 2)}\n`);
    if (sha256File(file) !== sha256) refuse("the app changed while it was checked");
    save({ versionCodeLast: code });
    publishRelease(home, tmp, code);
    passed = true;
    secrets.done();
    const aab = join(kept, basename(file));
    const detail = `${aab} (${sha256})`;
    return {
      folder: kept,
      file: aab,
      code,
      findings,
      verdict: keptVerdict(checked, findings, { subject: basename(kept), detail }),
    };
  } finally {
    if (tools && !passed) dropGame({ mobile, tools, steps, warn });
    unlock();
    if (tmp) removeTree(tmp);
  }
}
