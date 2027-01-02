// `mobile-release.mjs upgrade`: moves an Android project from Capacitor 8 to 9 with Capacitor's own
// migration, then puts back what the harness needs (exact versions, the signing rules) and proves the
// result with a checked debug build. It starts only when git holds every file it will change, stops at
// the first failure and never commits: the owner looks at the change first.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { lockAndroid } from "./android-lock.mjs";
import { checkNode } from "./capacitor-checks.mjs";
import { MAJORS, packagesFor, resolveMajor } from "./capacitor-majors.mjs";
import { spawnSync, spawnSyncCmd } from "./env-child.mjs";
import { androidEnv } from "./gradle-run.mjs";
import { ReleaseConfigError, updateRelease } from "./js-release-config.mjs";
import { buildDebug, capCli, checkMachine, emptyWww, loadMobile } from "./mobile-build.mjs";
import { installSigning } from "./mobile-signing.mjs";

/** Capacitor's migration starts Gradle by itself: without this, a daemon stays behind for hours. */
export const migrationEnv = (env) => ({
  ...androidEnv(env),
  npm_config_ignore_scripts: "true",
  GRADLE_OPTS: `${process.env.GRADLE_OPTS ?? ""} -Dorg.gradle.daemon=false`.trim(),
});

const TO = 9;
// What Capacitor 9's own Android template uses. Its migration only logs when it cannot set these.
const GRADLE = "9.8.2";
const PLUGIN = "9.4.1";
// The migration looks for exact text with \n line ends. Git on Windows gives these files \r\n, and
// then it skips the change without a word.
const EDITED = [
  "build.gradle",
  "settings.gradle",
  "variables.gradle",
  "gradle.properties",
  "app/build.gradle",
];

const refuse = (msg) => {
  throw new ReleaseConfigError(msg);
};
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

function must(r, what) {
  const said = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() || r.error?.message;
  if (r.status !== 0) refuse(`${what} failed:\n${said}`);
}

/** The steps that run outside programs. Tests replace them. */
export const UPGRADE_STEPS = {
  install: ({ mobile, scrub }) =>
    must(
      spawnSyncCmd("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts"], {
        cwd: mobile,
        encoding: "utf8",
        scrub,
      }),
      "npm install",
    ),
  migrate: ({ mobile, env, scrub }) =>
    must(
      spawnSync(
        process.execPath,
        [capCli(mobile), "migrate", "--noprompt", "--packagemanager", "npm"],
        {
          cwd: mobile,
          encoding: "utf8",
          input: "",
          env: migrationEnv(env),
          scrub,
        },
      ),
      "Capacitor's own migration",
    ),
  build: buildDebug,
};

function checkGit(home) {
  const git = (...args) => spawnSync("git", args, { cwd: home, encoding: "utf8" });
  const changed = git("status", "--porcelain", "--", ".");
  if (changed.status !== 0)
    refuse("the upgrade changes many files, so this project has to be in git first");
  if (changed.stdout.trim())
    refuse(
      `these changes are not committed. Commit them first, so that the upgrade can be taken back:\n${changed.stdout.trimEnd()}`,
    );
  const known = ["release.json", "mobile/package.json", "mobile/android/app/build.gradle"];
  if (git("ls-files", "--error-unmatch", "--", ...known).status !== 0)
    refuse(`${home} is not in git (is it ignored?), so the upgrade could not be taken back`);
}

/** Exact versions: the table's own, and for any other Capacitor plugin the one that was installed. */
function pin(mobile) {
  const file = join(mobile, "package.json");
  const project = readJson(file);
  const table = packagesFor(TO);
  for (const kind of ["dependencies", "devDependencies"]) {
    for (const name of Object.keys(project[kind] ?? {}))
      if (/^\^/.test(project[kind][name]) && name.startsWith("@capacitor/"))
        project[kind][name] = readJson(join(mobile, "node_modules", name, "package.json")).version;
    project[kind] = { ...project[kind], ...table[kind] };
  }
  writeJson(file, project);
}

function checkMigrated(mobile) {
  const has = (file, text) =>
    existsSync(join(mobile, "android", file)) &&
    readFileSync(join(mobile, "android", file), "utf8").includes(text);
  if (!has("gradle/wrapper/gradle-wrapper.properties", `gradle-${GRADLE}-`))
    refuse(`Capacitor's migration did not move the project to Gradle ${GRADLE}`);
  if (!has("build.gradle", `com.android.tools.build:gradle:${PLUGIN}'`))
    refuse(`Capacitor's migration did not move the project to Android's Gradle plugin ${PLUGIN}`);
  const found = resolveMajor(mobile);
  if (found.version !== MAJORS[TO].version)
    refuse(found.reason || `Capacitor ${found.version} is installed, not ${MAJORS[TO].version}`);
}

function change({ root, id, dir, home, mobile, tools, steps, say }) {
  const unlock = lockAndroid(home, { what: "upgrade", say });
  try {
    say("installing Capacitor 9's tools");
    const file = join(mobile, "package.json");
    const project = readJson(file);
    project.devDependencies = { ...project.devDependencies, ...packagesFor(TO).devDependencies };
    writeJson(file, project);
    steps.install({ mobile, ...tools });

    say("running Capacitor's own migration. This takes several minutes");
    emptyWww(mobile);
    for (const name of EDITED) {
      const at = join(mobile, "android", name);
      if (existsSync(at)) writeFileSync(at, readFileSync(at, "utf8").replaceAll("\r\n", "\n"));
    }
    steps.migrate({ mobile, ...tools });

    pin(mobile);
    steps.install({ mobile, ...tools });
    checkMigrated(mobile);
    installSigning(mobile, { say });
    updateRelease(root, id, (c) => ({ ...c, mobile: { ...c.mobile, capacitor: TO } }), { dir });
  } finally {
    unlock();
  }
}

/** → { verdict, folder, file }, or { already: true } when there is nothing to do. */
export function upgradeMobile({
  root,
  id,
  dir,
  to,
  env,
  scrub,
  say = () => {},
  warn = () => {},
  steps = UPGRADE_STEPS,
  machine = checkMachine,
  node = process.versions.node,
}) {
  if (Number(to) !== TO) refuse(`name the version to move to: --to ${TO}. There is no other yet`);
  const { home, mobile, major } = loadMobile(root, id, { dir, warn });
  if (major === TO) return { already: true };
  if (major !== TO - 1) refuse(`only a Capacitor ${TO - 1} project can move to ${TO}`);
  const right = checkNode({ node, need: MAJORS[TO] });
  if (right.status !== "pass") refuse(`${right.text}: ${right.fix}`);
  checkGit(home);
  machine({ major: TO, env, warn });
  warn("players with Android 7 will get no more updates: Capacitor 9 needs Android 8 or newer");

  let done = false;
  try {
    change({ root, id, dir, home, mobile, tools: { env, scrub }, steps, say });
    const built = steps.build({ root, id, dir, env, say, warn });
    done = Boolean(built.folder);
    if (done) {
      say("the upgrade is finished and nothing was committed. Try the app on a phone:");
      say(`node .playdreams/scripts/mobile-release.mjs debug --id ${id} --install`);
      say("then look at the change and commit it");
    }
    return built;
  } finally {
    if (!done) {
      const at = relative(root, home).replaceAll("\\", "/");
      warn("the upgrade stopped halfway. The files are left as they are. To go back, run:");
      say(`git restore --staged --worktree "${at}"`);
      say(`git clean -fd "${at}/mobile"`);
      say(`npm ci --prefix "${at}/mobile"`);
    }
  }
}
