// Builds the debug app of a release: a fresh web build with the native shell, copied into the Android
// project, built by Gradle, checked as a finished file, and only then given its final name.
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { renderRows, verifyDebugApk } from "../capacitor-verify.mjs";
import { HARNESS_ROOT } from "../paths.mjs";
import { sha256File } from "../release-verify-core.mjs";
import { lockAndroid } from "./android-lock.mjs";
import { pageSizeReport } from "./android-page-size.mjs";
import { keptVerdict, rowProblems } from "./app-rules.mjs";
import { checkJava, checkNode, checkSdk } from "./capacitor-checks.mjs";
import { MAJORS, resolveMajor } from "./capacitor-majors.mjs";
import { spawnSync } from "./env-child.mjs";
import { androidEnv, gradleApp } from "./gradle-run.mjs";
import { moveFolder, openBuild, publishBuild, removeTree } from "./js-release-builds.mjs";
import { loadRelease, ReleaseConfigError } from "./js-release-config.mjs";
import { budgetProblems, listSite, measureSite } from "./js-release-manifest.mjs";
import { buildSite } from "./js-release-site.mjs";
import { dropLocalNetwork } from "./mobile-live-marks.mjs";
import { applyShell } from "./mobile-shell.mjs";
import { releaseSecrets } from "./release-scan.mjs";
import { webSecrets } from "./web-secrets.mjs";

const refuse = (msg) => {
  throw new ReleaseConfigError(msg);
};
export const ask = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { encoding: "utf8", timeout: 30_000, input: "", ...opts });

const PLACEHOLDER = ".playdreams/engines/web/release/mobile/www-placeholder.html";

/** Take the game out of the project again: a page that says what www/ is for is all that stays. */
export function emptyWww(mobile) {
  removeTree(join(mobile, "www"));
  removeTree(join(mobile, "android/app/src/main/assets/public"));
  mkdirSync(join(mobile, "www"));
  copyFileSync(join(HARNESS_ROOT, PLACEHOLDER), join(mobile, "www/index.html"));
}

/** Capacitor's CLI, from the project itself: the pinned version, never one that npx would fetch. */
export const capCli = (mobile) => join(mobile, "node_modules/@capacitor/cli/bin/capacitor");

/** The steps that run outside programs. Tests replace them. */
export const STEPS = {
  site: buildSite,
  sync({ mobile, env, scrub }) {
    const opts = { cwd: mobile, encoding: "utf8", input: "", env: androidEnv(env), scrub };
    const r = spawnSync(process.execPath, [capCli(mobile), "sync", "android"], opts);
    if (r.status !== 0)
      refuse(
        `copying the game into the Android project failed:\n${`${r.stdout ?? ""}${r.stderr ?? ""}`.trim() || r.error?.message}`,
      );
  },
  gradle: gradleApp,
  verify: verifyDebugApk,
};

/**
 * Release `id` with its Android project. Refuses when there is none, or its packages are not there. Any
 * other doubt about them is a warning: the tools say themselves when they cannot work.
 */
export function loadMobile(root, id, { dir, warn }) {
  const release = loadRelease(root, id, { dir });
  const mobile = join(release.home, "mobile");
  if (!release.config.mobile || !existsSync(join(mobile, "android")))
    refuse(
      `"${id}" has no Android project yet. Create it with: node .playdreams/scripts/mobile-release.mjs init --id ${id}`,
    );
  const found = resolveMajor(mobile);
  if (found.status === "absent") refuse(found.reason);
  if (found.status !== "pass") warn(`${found.reason}. The app may not work`);
  return { ...release, mobile, major: found.major, version: found.version };
}

/** Refuse before minutes of building when this computer cannot finish. */
export function checkMachine({ major, env, warn, node = process.versions.node, run = ask }) {
  const need = MAJORS[major];
  if (!need) return; // newer than the table: already warned about
  const rows = [
    checkNode({ node, need }),
    checkJava({ env, need, run }),
    ...checkSdk({ env, need }),
  ];
  const bad = rows.filter((r) => r.status === "fail");
  if (bad.length) refuse(bad.map((r) => `${r.text}: ${r.fix}`).join(". "));
  for (const r of rows.filter((x) => x.status === "unverifiable")) warn(r.text);
}

// The game as the app will hold it. The budgets are about download time on the web: only a warning.
export function makeSite({ root, sourceDir, config, tmp, steps, secrets, warn }) {
  const made = steps.site({ root, sourceDir, tmp, base: "./", secrets });
  const { site, env, notes, findings = [] } = made;
  for (const n of [...notes, ...applyShell(site).notes]) warn(n);
  const files = listSite(site);
  const size = measureSite(site, files);
  for (const p of [...budgetProblems(size, config.budgets), ...findings, ...size.missing]) warn(p);
  for (const ref of size.fromHost)
    warn(`${ref} comes from a web host, which an app does not have. It will not load`);
  return { site, env, files };
}

/** After a build that failed: no file of its game stays in the Android project. Never throws. */
export function dropGame({ mobile, tools, steps, warn }) {
  try {
    emptyWww(mobile);
    steps.sync({ mobile, ...tools });
  } catch (e) {
    warn(`the refused game could not be taken out of ${mobile} completely (${e.message})`);
  }
}

/** → { verdict, folder, file, appId, findings }. What the checks found goes with the app as warnings. */
export function buildDebug({
  root,
  id,
  dir,
  env,
  say = () => {},
  warn = () => {},
  steps = STEPS,
  machine = checkMachine,
}) {
  const { config, home, sourceDir, mobile, major, version } = loadMobile(root, id, { dir, warn });
  machine({ major, env, warn });
  const secrets = webSecrets({ root, sourceDir, mobile, platform: "android", warn });
  const { tmp } = openBuild(home);
  let unlock;
  let tools;
  let passed = false;
  try {
    say(`building ${config.source}`);
    const from = { root, sourceDir, config, tmp, steps, secrets, warn };
    const { site, env: found, files } = makeSite(from);
    unlock = lockAndroid(home, { say });
    say("building the Android app. The first time also downloads Gradle and takes several minutes");
    removeTree(join(mobile, "www"));
    moveFolder(site, join(mobile, "www"));
    tools = { env: found.env, scrub: found.scrub };
    dropLocalNetwork(mobile);
    steps.sync({ mobile, ...tools });
    const file = join(tmp, `${id}-debug.apk`);
    const log = join(tmp, "gradle.log");
    const android = join(mobile, "android");
    steps.gradle({ android, task: "assembleDebug", type: ".apk", to: file, log, ...tools });

    secrets.app(file, { into: join(home, "builds") });
    const checked = steps.verify({
      file,
      appId: config.mobile.appId,
      files,
      env: found.env,
      secrets: releaseSecrets(found),
    });
    say(`checking the finished app:\n${renderRows(checked)}`);
    const findings = rowProblems(checked.rows).map((f) => f.text);
    const pages = pageSizeReport(file, "capacitor");
    if (pages.warning) findings.push(pages.warning);
    if (pages.note) say(pages.note);
    for (const text of findings) warn(text);
    const record = {
      schema: 1,
      id,
      variant: "debug",
      version: config.version,
      capacitor: version,
      file: basename(file),
      sha256: sha256File(file),
      checks: checked.rows,
      findings,
      files,
    };
    writeFileSync(join(tmp, "verdict.json"), `${JSON.stringify(record, null, 2)}\n`);
    const folder = publishBuild(home, tmp, "debug");
    passed = true;
    secrets.done();
    const apk = join(folder, basename(file));
    return {
      folder,
      file: apk,
      appId: config.mobile.appId,
      findings,
      verdict: keptVerdict(checked, findings, { subject: basename(folder), detail: apk }),
    };
  } finally {
    // A game that was refused must not stay where the next app would pick it up.
    if (tools && !passed) dropGame({ mobile, tools, steps, warn });
    unlock?.();
    removeTree(tmp);
  }
}
