// Creates release/<id>/mobile/: the Capacitor project that turns a JS game into an Android app. It is
// its own npm project, so the game never gains a dependency. Built in a temporary folder and moved
// into place when it is complete; an existing one is never changed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_ROOT } from "../paths.mjs";
import { checkNode } from "./capacitor-checks.mjs";
import {
  DEFAULT_MAJOR,
  MAJORS,
  packagesFor,
  recordedMajor,
  SUPPORTED,
} from "./capacitor-majors.mjs";
import { spawnSync, spawnSyncCmd } from "./env-child.mjs";
import { moveFolder, openBuild, removeTree } from "./js-release-builds.mjs";
import {
  appIdProblem,
  createRelease,
  defaultSource,
  loadRelease,
  newRelease,
  RELEASE_FILE,
  ReleaseConfigError,
  releasePath,
  releaseProblems,
  updateRelease,
} from "./js-release-config.mjs";
import {
  activityFile,
  blackBackground,
  fullScreenActivity,
  STYLES_FILE,
} from "./mobile-fullscreen.mjs";
import { installSigning } from "./mobile-signing.mjs";

const TEMPLATES = join(HARNESS_ROOT, ".playdreams/engines/web/release/mobile");
const MANIFEST = "android/app/src/main/AndroidManifest.xml";
const PLAY_LIMIT = 2_100_000_000;
// The "user" values allow both ways up of a landscape or portrait game, unless the player has
// locked rotation.
const SCREEN = { landscape: "userLandscape", portrait: "userPortrait", any: "fullUser" };

const refuse = (msg) => {
  throw new ReleaseConfigError(msg);
};
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const must = (r, what) => {
  if (r.status !== 0)
    refuse(`${what} failed:\n${`${r.stdout ?? ""}${r.stderr ?? ""}`.trim() || r.error?.message}`);
};

/** The two outside programs init runs. Tests replace them. */
export const TOOLS = {
  install: (dir) =>
    must(
      spawnSyncCmd("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts"], {
        cwd: dir,
        encoding: "utf8",
      }),
      "npm install",
    ),
  addAndroid: (dir) =>
    must(
      spawnSync(
        process.execPath,
        [join(dir, "node_modules/@capacitor/cli/bin/capacitor"), "add", "android"],
        { cwd: dir, encoding: "utf8", input: "" },
      ),
      "adding the Android project",
    ),
};

function setAttribute(xml, tag, name, value) {
  const found = tag.exec(xml)?.[0];
  if (!found)
    return refuse(
      "AndroidManifest.xml does not look like the one Capacitor makes, so it was not changed",
    );
  const attr = `android:${name}="${value}"`;
  const old = new RegExp(`android:${name}="[^"]*"`);
  const next = old.test(found)
    ? found.replace(old, () => attr)
    : found.replace(/^(<\w+)(\s+)/, (_, open, gap) => `${open}${gap}${attr}${gap}`);
  return xml.replace(found, () => next);
}

/**
 * Mark the app as a game (large screens ignore the orientation of any other app), set the
 * orientation, and say explicitly that Android may back up saves (decision D6).
 */
export function gameManifest(xml, orientation) {
  const app = /<application\s[^>]*>/;
  let out = setAttribute(xml, app, "allowBackup", "true");
  out = setAttribute(out, app, "appCategory", "game");
  const main = /<activity\s[^>]*android:name="\.MainActivity"[^>]*>/;
  return setAttribute(out, main, "screenOrientation", SCREEN[orientation]);
}

// versionCode = offset + minutes since 1970. An app already published with higher codes needs an
// offset, because Google Play accepts only rising ones.
export function offsetFor(last, now) {
  if (last === undefined) return 0;
  const n = Number(last);
  if (!/^\d+$/.test(last) || n < 1 || n >= PLAY_LIMIT)
    refuse(`--last-version-code must be a whole number from 1 to ${PLAY_LIMIT - 1}`);
  return Math.max(0, n + 1 - Math.floor(now() / 60_000));
}

function writeProject(dir, { id, major, config }) {
  mkdirSync(join(dir, "www"), { recursive: true });
  writeJson(join(dir, "package.json"), {
    ...readJson(join(TEMPLATES, "package.json")),
    name: `${id}-mobile`,
    ...packagesFor(major),
  });
  writeJson(join(dir, "capacitor.config.json"), {
    ...readJson(join(TEMPLATES, "capacitor.config.json")),
    appId: config.mobile.appId,
    appName: config.name,
  });
  for (const [from, to] of [
    ["gitignore", ".gitignore"],
    ["www-placeholder.html", "www/index.html"],
  ])
    writeFileSync(join(dir, to), readFileSync(join(TEMPLATES, from)));
}

const eachMajor = SUPPORTED.map((m) => `--capacitor ${m}`).join(" or ");

// The major for a new mobile/: the one asked for, else the one this release had. A release that had
// one but does not say which is never given the default: a different major drops older phones.
function chooseMajor(asked, saved) {
  if (asked === undefined && saved && saved.capacitor === undefined)
    refuse(
      `release.json does not say which Capacitor version this app was made with. Name it: ${eachMajor}`,
    );
  const major = asked ?? saved?.capacitor ?? DEFAULT_MAJOR;
  if (MAJORS[major]) return major;
  return refuse(
    asked === undefined
      ? `release.json names Capacitor ${major}, but the harness can only make ${SUPPORTED.join(" or ")}. Name one: ${eachMajor}`
      : `--capacitor must be ${SUPPORTED.join(" or ")}`,
  );
}

/**
 * Create the mobile project of release `id`. → { created, dir, config, major }.
 * An existing one is left as it is; only a major that release.json lacks is added there (`recorded`).
 * When only the folder was lost, release.json's own mobile settings are used again: the app may
 * already be published, so its ID never changes and its version codes never go down.
 * Everything that can be refused is refused before the first write or download.
 */
export function initMobile({
  root,
  id,
  dir,
  source,
  name,
  appId,
  orientation,
  major: asked,
  lastVersionCode,
  node = process.versions.node,
  now = Date.now,
  tools = TOOLS,
}) {
  const home = releasePath(root, id, { dir });
  const target = join(home, "mobile");
  const known = existsSync(join(home, RELEASE_FILE)) && loadRelease(root, id, { dir }).config;
  const saved = known?.mobile;
  if (saved && appId !== undefined && appId !== saved.appId)
    refuse(
      `--app-id ${appId} is not this release's app ID, ${saved.appId}. It can never change once the app is published. For another app, use another --id`,
    );
  if (existsSync(target)) {
    const had = recordedMajor(target);
    if (!saved || !existsSync(join(target, MANIFEST)))
      refuse(
        `${target} exists but is not a finished project. Move it away, then run init again${had ? ` with --capacitor ${had}` : ""}`,
      );
    if (saved.capacitor !== undefined || !(had >= SUPPORTED[0]))
      return { created: false, dir: target, config: known };
    const add = (c) => ({ ...c, mobile: { ...c.mobile, capacitor: had } });
    const config = updateRelease(root, id, add, { dir });
    return { created: false, dir: target, config, recorded: had };
  }

  const major = chooseMajor(asked, saved);
  const useAppId = appId ?? saved?.appId;
  const why = appIdProblem(useAppId);
  if (why) refuse(`--app-id ${why}. It can never change once the app is published`);
  const from = known ? known.source : (source ?? defaultSource(root, id));
  if (!from) refuse(`there is no game at prototypes/${id}. Name its folder with --source <folder>`);

  const settings = {
    appId: useAppId,
    orientation: orientation ?? saved?.orientation ?? "any",
    versionCodeOffset: Math.max(saved?.versionCodeOffset ?? 0, offsetFor(lastVersionCode, now)),
    capacitor: major,
    ...(saved?.versionCodeLast ? { versionCodeLast: saved.versionCodeLast } : {}),
  };
  const finish = (c) => ({
    ...c,
    name: name ?? c.name,
    mobile: settings,
  });
  const config = finish(known || newRelease({ source: from, name: name ?? id }));
  const problems = releaseProblems(config);
  if (problems.length) refuse(problems.join("; "));
  const nodeCheck = checkNode({ node, need: MAJORS[major] });
  if (nodeCheck.status !== "pass") refuse(`${nodeCheck.text}: ${nodeCheck.fix}`);

  createRelease(root, id, { source: from, name: config.name, dir });
  const { tmp } = openBuild(home);
  try {
    const work = join(tmp, "mobile");
    writeProject(work, { id, major, config });
    tools.install(work);
    tools.addAndroid(work);
    const manifest = join(work, MANIFEST);
    writeFileSync(manifest, gameManifest(readFileSync(manifest, "utf8"), settings.orientation));
    const edit = (file, change) =>
      writeFileSync(join(work, file), change(readFileSync(join(work, file), "utf8")));
    edit(activityFile(settings.appId), fullScreenActivity);
    edit(STYLES_FILE, blackBackground);
    installSigning(work);
    // release.json first: a project folder without its settings would look unfinished.
    updateRelease(root, id, finish, { dir });
    moveFolder(work, target);
  } finally {
    removeTree(tmp);
  }
  return { created: true, dir: target, config, major };
}
