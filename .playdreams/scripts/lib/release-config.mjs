// The project's iOS release DECLARATION: the `release.ios` block of `.playdreams/config.json`.
//
// Everything project-shaped the iOS release tooling needs comes from here, never from code: which
// optional stacks the game ships (Firebase, GameAnalytics, native plugins), where its AdMob ids live,
// and whether external TestFlight is opted in. Every existing project has no `release` block, so an
// absent file or block yields the safe defaults and NO errors.
//
// A BROKEN DECLARATION IS NEVER A QUIET DEFAULT. A misspelled stack, a wrong type, malformed JSON:
// each lands in `errors`, which the preflight turns into a blocker, so a typo can never yield
// `ready: true` with the check it meant to switch on silently absent. The affected field keeps its
// SAFE value meanwhile — above all `testflightExternal`, which is true only for the boolean `true`
// (the string "true" opts nothing in).
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const CONFIG_REL = ".playdreams/config.json";
export const KNOWN_STACKS = Object.freeze(["firebase", "gameanalytics", "native-plugins"]);
export const DEFAULT_ADMOB_APP_ID_KEY = "general/ios/app_id";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string" && v.trim() !== "";

function defaults() {
  return {
    testflightExternal: false,
    stacks: [],
    unknownStacks: [],
    admob: null,
    nativePlugins: [],
    gameAnalytics: null,
  };
}

// `{ file, const }` — a GDScript file (game-dir relative) and the const name holding an id.
function fileConst(v, where, errors) {
  if (isObj(v) && isStr(v.file) && isStr(v.const)) return { file: v.file, const: v.const };
  errors.push(`${where} must be { "file": "<path>", "const": "<NAME>" }`);
  return null;
}

function readAdmob(v, errors) {
  if (v === undefined || v === null) return null;
  if (!isObj(v)) {
    errors.push("release.ios.admob must be an object");
    return null;
  }
  let appIdKey = DEFAULT_ADMOB_APP_ID_KEY;
  if (v.appIdKey !== undefined) {
    if (isStr(v.appIdKey)) appIdKey = v.appIdKey;
    else errors.push("release.ios.admob.appIdKey must be a non-empty string");
  }
  const units = [];
  if (v.units !== undefined) {
    if (!Array.isArray(v.units)) errors.push("release.ios.admob.units must be an array");
    else
      v.units.forEach((u, i) => {
        const fc = fileConst(u, `release.ios.admob.units[${i}]`, errors);
        if (fc) units.push(fc);
      });
  }
  let testFlag = null;
  if (v.testFlag !== undefined && v.testFlag !== null)
    testFlag = fileConst(v.testFlag, "release.ios.admob.testFlag", errors);
  return { appIdKey, units, testFlag };
}

function readNativePlugins(v, errors) {
  if (v === undefined) return [];
  if (!Array.isArray(v)) {
    errors.push("release.ios.nativePlugins must be an array");
    return [];
  }
  const out = [];
  v.forEach((p, i) => {
    const where = `release.ios.nativePlugins[${i}]`;
    if (!isObj(p) || !isStr(p.path)) {
      errors.push(`${where} must be { "path": "<game-dir path>", "tracked"?: true|false }`);
      return;
    }
    if (p.tracked !== undefined && typeof p.tracked !== "boolean") {
      errors.push(`${where}.tracked must be a boolean`);
      return;
    }
    out.push({ path: p.path, tracked: p.tracked === true });
  });
  return out;
}

function readGameAnalytics(v, errors) {
  if (v === undefined || v === null) return null;
  if (isObj(v) && isStr(v.secretsFile)) return { secretsFile: v.secretsFile };
  errors.push('release.ios.gameAnalytics must be { "secretsFile": "<game-dir path>" }');
  return null;
}

export function readReleaseConfig(root, { readFileFn = readFileSync } = {}) {
  const ios = defaults();
  const errors = [];
  let text;
  try {
    text = readFileFn(join(root, CONFIG_REL), "utf8");
  } catch {
    return { ios, errors }; // no config file: every existing project — all defaults
  }
  let cfg;
  try {
    cfg = JSON.parse(text);
  } catch (e) {
    errors.push(`${CONFIG_REL} is not valid JSON (${e.message})`);
    return { ios, errors };
  }
  const release = isObj(cfg) ? cfg.release : undefined;
  if (release === undefined) return { ios, errors };
  if (!isObj(release)) {
    errors.push("release must be an object");
    return { ios, errors };
  }
  const v = release.ios;
  if (v === undefined) return { ios, errors };
  if (!isObj(v)) {
    errors.push("release.ios must be an object");
    return { ios, errors };
  }

  if (v.testflightExternal !== undefined) {
    if (typeof v.testflightExternal === "boolean") ios.testflightExternal = v.testflightExternal;
    else
      errors.push(
        `release.ios.testflightExternal must be the boolean true or false, got ${JSON.stringify(v.testflightExternal)} — external TestFlight stays OFF`,
      );
  }

  if (v.stacks !== undefined) {
    if (!Array.isArray(v.stacks)) errors.push("release.ios.stacks must be an array of names");
    else
      for (const s of v.stacks) {
        if (KNOWN_STACKS.includes(s)) {
          if (!ios.stacks.includes(s)) ios.stacks.push(s);
        } else {
          ios.unknownStacks.push(String(s));
          errors.push(
            `release.ios.stacks names an unsupported stack ${JSON.stringify(s)} (supported: ${KNOWN_STACKS.join(", ")}) — its checks would silently not run`,
          );
        }
      }
  }

  ios.admob = readAdmob(v.admob, errors);
  ios.nativePlugins = readNativePlugins(v.nativePlugins, errors);
  ios.gameAnalytics = readGameAnalytics(v.gameAnalytics, errors);
  return { ios, errors };
}
