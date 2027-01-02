// release/<id>/release.json: what a JS game's web and mobile releases are built from. Committed by
// the project and written by the two `init` commands. A build writes it in two cases only: it makes
// a release, or the owner names a higher --last-version-code.
//
//   { schema, source, name, version, web: { base, pwa }, budgets: { initialJsGzipKB, totalMB },
//     mobile?: { appId, orientation, versionCodeOffset, capacitor?, versionCodeLast? } }
//
// mobile.capacitor is the major to use when mobile/ has to be made again. While mobile/ exists, its
// lockfile decides. Older files may not have it. mobile.versionCodeLast is the version code of the
// newest release, so that another computer or a wrong clock does not go below it. It is not the owner's
// confirmation of the first code: that is never read from this file (version-code.mjs).
//
// Unknown keys are refused: a misspelt setting must not be ignored in silence.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { gameDirMode, gameDirRel, readConfig } from "./game-dir-config.mjs";
import { ReleaseConfigError } from "./release-config-error.mjs";
import { escapesDir } from "./win-cmd.mjs";

export const RELEASE_DIR = "release";
export const RELEASE_FILE = "release.json";
export const ORIENTATIONS = ["landscape", "portrait", "any"];
// Starting points, not limits of the platform: Phaser ships unminified at about 1.2 MB gzipped.
export const DEFAULT_BUDGETS = Object.freeze({ initialJsGzipKB: 1500, totalMB: 50 });
// Play's limit is 2,100,000,000 and the clock part is about 30 million (plan section 6.8).
export const MAX_VERSION_CODE_OFFSET = 2_000_000_000;

export { ReleaseConfigError };

const refuse = (msg) => {
  throw new ReleaseConfigError(msg);
};

const isSlug = (id) => typeof id === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id);
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v) => typeof v === "string" && v.trim() !== "";
const positive = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;

// Words Java reserves: Gradle uses the app ID as a package name, so one of these breaks the build.
const JAVA_WORDS = new Set(
  (
    "abstract assert boolean break byte case catch char class const continue default do double else " +
    "enum extends false final finally float for goto if implements import instanceof int interface " +
    "long native new null package private protected public return short static strictfp super switch " +
    "synchronized this throw throws transient true try void volatile while"
  ).split(" "),
);

/** Why `id` cannot be an Android application ID, or null when it can. */
export function appIdProblem(id) {
  if (!text(id)) return "is missing";
  const parts = id.split(".");
  if (parts.length < 2) return "needs at least two parts, such as com.studio.mygame";
  const bad = parts.find((p) => !/^[A-Za-z][A-Za-z0-9_]*$/.test(p));
  if (bad !== undefined)
    return `has the part "${bad}"; each part starts with a letter and uses only letters, digits and _`;
  const word = parts.find((p) => JAVA_WORDS.has(p));
  return word ? `uses the Java word "${word}", which breaks the Android build` : null;
}

const parts = (source) =>
  source
    .replaceAll("\\", "/")
    .split("/")
    .filter((p) => p && p !== ".");

/** One spelling for a game folder ("./a//b/" is "a/b"). Only for a source without a problem. */
const plainSource = (source) => parts(source).join("/");

function sourceProblem(source) {
  if (!text(source)) return "source is missing";
  const s = source.replaceAll("\\", "/");
  if (/^\/|^[A-Za-z]:/.test(s) || s.split("/").includes(".."))
    return `source "${source}" must be a folder inside the project`;
  const clean = parts(source);
  if (!clean.length) return "source cannot be the project root: move the game into its own folder";
  if (clean[0] === RELEASE_DIR) return `source "${source}" cannot be inside ${RELEASE_DIR}/`;
  return null;
}

const KEYS = {
  "": ["schema", "source", "name", "version", "web", "budgets", "mobile"],
  web: ["base", "pwa"],
  budgets: ["initialJsGzipKB", "totalMB"],
  mobile: ["appId", "orientation", "versionCodeOffset", "capacitor", "versionCodeLast"],
};

/** Every problem in a parsed release.json, as messages that name the key. Empty means valid. */
export function releaseProblems(c) {
  if (!isObject(c)) return ["release.json must hold an object"];
  if (c.schema !== 1) return [`schema must be 1, got ${JSON.stringify(c.schema)}`];
  const out = [];
  const check = (ok, msg) => ok || out.push(msg);
  const src = sourceProblem(c.source);
  check(!src, src);
  check(text(c.name), "name is missing");
  check(/^\d+\.\d+\.\d+$/.test(c.version ?? ""), "version must look like 1.0.0");
  for (const [section, known] of Object.entries(KEYS)) {
    const o = section ? c[section] : c;
    if (section === "mobile" && o === undefined) continue;
    if (!isObject(o)) {
      out.push(`${section} must be an object`);
      continue;
    }
    for (const k of Object.keys(o))
      check(known.includes(k), `unknown key "${section ? `${section}.` : ""}${k}"`);
  }
  if (isObject(c.web)) {
    const base = c.web.base;
    check(
      base === "./" || (typeof base === "string" && /^\/([\w.~-]+\/)*$/.test(base)),
      'web.base must be "./" or an absolute path such as "/games/my-game/"',
    );
    check(typeof c.web.pwa === "boolean", "web.pwa must be true or false");
  }
  if (isObject(c.budgets))
    for (const k of KEYS.budgets) check(positive(c.budgets[k]), `budgets.${k} must be above 0`);
  if (isObject(c.mobile)) {
    const { appId, orientation, versionCodeOffset: off, capacitor } = c.mobile;
    const last = c.mobile.versionCodeLast;
    const why = appIdProblem(appId);
    check(!why, `mobile.appId ${why}`);
    check(
      ORIENTATIONS.includes(orientation),
      `mobile.orientation must be one of ${ORIENTATIONS.join(", ")}`,
    );
    check(
      Number.isInteger(off) && off >= 0 && off <= MAX_VERSION_CODE_OFFSET,
      `mobile.versionCodeOffset must be a whole number from 0 to ${MAX_VERSION_CODE_OFFSET}`,
    );
    check(
      capacitor === undefined || (Number.isInteger(capacitor) && capacitor >= 8),
      "mobile.capacitor must be a major version, 8 or newer",
    );
    check(
      last === undefined || (Number.isInteger(last) && last > 0),
      "mobile.versionCodeLast must be a version code. Only a release writes it",
    );
  }
  return out;
}

const NOT_A_RELEASE_DIR = new Set(["prototypes", "node_modules", "docs", "src", "tests"]);

/** The folder of one release, checked: `<root>/<dir>/<id>`. */
export function releasePath(root, id, { dir = RELEASE_DIR } = {}) {
  if (!isSlug(id))
    refuse(`--id "${id ?? ""}" must use lowercase letters, digits and single hyphens`);
  if (!/^[A-Za-z0-9][\w-]*$/.test(dir) || NOT_A_RELEASE_DIR.has(dir.toLowerCase()))
    refuse(`--dir "${dir}" must be the plain name of a folder in the project root`);
  return join(resolve(root), dir, id);
}

function containedSource(root, source) {
  const abs = join(resolve(root), source);
  if (!existsSync(abs)) refuse(`the game folder ${source} does not exist`);
  const rel = relative(realpathSync(resolve(root)), realpathSync(abs));
  if (!rel || escapesDir(rel)) refuse(`the game folder ${source} is a link outside the project`);
  return abs;
}

/** Read and check one release: { config, home, sourceDir, file }. Throws ReleaseConfigError. */
export function loadRelease(root, id, opts = {}) {
  const home = releasePath(root, id, opts);
  const file = join(home, RELEASE_FILE);
  if (!existsSync(file))
    refuse(
      `no ${RELEASE_FILE} for "${id}". Create it with: node .playdreams/scripts/web-release.mjs init --id ${id}`,
    );
  let config;
  try {
    config = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    refuse(`${file} is not valid JSON (${e.message})`);
  }
  const problems = releaseProblems(config);
  if (problems.length) refuse(`${file}: ${problems.join("; ")}`);
  config.source = plainSource(config.source);
  return { config, home, file, sourceDir: containedSource(root, config.source) };
}

/** The game folder `id` most likely means: its prototype, else a single game in its own folder. */
export function defaultSource(root, id) {
  if (existsSync(join(root, "prototypes", id, "package.json"))) return `prototypes/${id}`;
  const cfg = readConfig(root);
  return cfg && gameDirMode(cfg) === "subdir" ? gameDirRel(cfg) : null;
}

// A release/ folder is ours when it is empty or already holds a release of ours.
function isForeign(parent) {
  if (!existsSync(parent)) return false;
  const names = readdirSync(parent);
  return names.length > 0 && !names.some((n) => existsSync(join(parent, n, RELEASE_FILE)));
}

const save = (file, config) => writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);

/** The contents of a new release.json. */
export const newRelease = ({ source, name }) => ({
  schema: 1,
  source,
  name,
  version: "1.0.0",
  web: { base: "./", pwa: false },
  budgets: { ...DEFAULT_BUDGETS },
});

/** Write a new release.json. An existing one is left as it is ({ created: false }). */
export function createRelease(root, id, { source, name, dir = RELEASE_DIR }) {
  const home = releasePath(root, id, { dir });
  const file = join(home, RELEASE_FILE);
  if (existsSync(file)) return { created: false, file, home };
  if (isForeign(join(home, "..")) || (existsSync(home) && readdirSync(home).length))
    refuse(
      `${dir}/ already holds files that are not a PlayDreams release. Nothing was changed. Use --dir <folder name> to keep releases somewhere else`,
    );
  const config = newRelease({ source, name });
  const problems = releaseProblems(config);
  if (problems.length) refuse(problems.join("; "));
  config.source = plainSource(source);
  containedSource(root, config.source);
  mkdirSync(home, { recursive: true });
  save(file, config);
  return { created: true, file, home };
}

/** Rewrite release.json through `change(config)`, refusing a result that would not load. */
export function updateRelease(root, id, change, opts = {}) {
  const { config, file } = loadRelease(root, id, opts);
  const next = change(config);
  const problems = releaseProblems(next);
  if (problems.length) refuse(`release.json was not changed: ${problems.join("; ")}`);
  save(file, next);
  return next;
}
