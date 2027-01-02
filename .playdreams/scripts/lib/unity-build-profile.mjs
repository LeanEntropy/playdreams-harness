// Unity build profiles, read from their text files: which one fits a target, and the Android format.
// `-build` needs `-activeBuildProfile`, so a project without a profile cannot be built from the
// command line. The output's extension decides nothing: with "Build App Bundle" off, Unity 6000.7
// writes an APK into Game.aab and reports success.
import { closeSync, openSync, readdirSync, readFileSync, readSync, writeFileSync } from "node:fs";
import path from "node:path";

/** `buildTargets` are Unity's BuildTarget numbers; `platform` is the id of the plain platform. */
export const TARGETS = {
  "android-aab": {
    platformName: "Android",
    buildTargets: [13],
    platform: "b9b35072a6f44c2e863f17467ea3dc13",
    ext: ".aab",
    module: "AndroidPlayer",
    install: "Android Build Support",
  },
  "android-apk": {
    platformName: "Android",
    buildTargets: [13],
    platform: "b9b35072a6f44c2e863f17467ea3dc13",
    ext: ".apk",
    module: "AndroidPlayer",
    install: "Android Build Support",
  },
  windows: {
    platformName: "Windows",
    buildTargets: [5, 19], // 32-bit, 64-bit
    platform: "4e3c793746204150860bf175a9a41a05",
    ext: ".exe",
    module: "WindowsStandaloneSupport",
    install: "Windows Build Support",
  },
};

const PROFILE_SCRIPT = "m_Script: {fileID: 15003, guid: 0000000000000000e000000000000000";
const HEAD_BYTES = 4096;

function head(file) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    return buf.toString("utf8", 0, readSync(fd, buf, 0, HEAD_BYTES, 0));
  } finally {
    closeSync(fd);
  }
}

const field = (text, name) => new RegExp(`^ *${name}: *(\\S*) *\\r?$`, "m").exec(text)?.[1] ?? null;

/** -> { buildTarget, platform } or null when the text is not a build profile. */
export function parseProfile(text) {
  if (!text.includes(PROFILE_SCRIPT)) return null;
  return {
    buildTarget: Number(field(text, "m_BuildTarget")),
    platform: field(text, "m_PlatformId") || null,
  };
}

/** Every build profile under Assets/ -> [{ rel, buildTarget, platform, development }], rel with forward slashes. */
export function findProfiles(project) {
  return readdirSync(path.join(project, "Assets"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".asset"))
    .map((e) => path.join(e.parentPath, e.name))
    .map((f) => {
      const profile = parseProfile(head(f));
      const rel = path.relative(project, f).replaceAll("\\", "/");
      return profile && { rel, ...profile, development: isDevelopment(readFileSync(f, "utf8")) };
    })
    .filter(Boolean)
    .sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

const RELEASE_NAME = /release|store|production|\bprod\b/i;

// Of several, the one for players: not a development build, and named after a release if need be.
function forPlayers(fit) {
  const normal = fit.filter((p) => !p.development);
  const named = normal.filter((p) => RELEASE_NAME.test(path.posix.basename(p.rel)));
  return [normal, named].find((list) => list.length === 1)?.[0];
}

/**
 * The profile to build -> { rel, note? } or { error }. `wanted` is the --profile value. Without one, the
 * only profile that fits is taken, or the obvious one for players: `note` says which.
 */
export function chooseProfile(profiles, target, wanted = null) {
  const t = TARGETS[target];
  if (wanted) {
    const rel = wanted.replaceAll("\\", "/").replace(/^\.\//, "");
    const hit = profiles.find((p) => p.rel === rel);
    if (!hit)
      return {
        error: `no build profile at ${rel}${profiles.length ? `. Found: ${profiles.map((p) => p.rel).join(", ")}` : ""}`,
      };
    if (!t.buildTargets.includes(hit.buildTarget))
      return { error: `the build profile ${rel} is not for ${t.platformName}` };
    return { rel };
  }
  const fit = profiles.filter(
    (p) => t.buildTargets.includes(p.buildTarget) && (!p.platform || p.platform === t.platform),
  );
  if (fit.length === 1) return { rel: fit[0].rel };
  const obvious = forPlayers(fit);
  if (obvious)
    return {
      rel: obvious.rel,
      note: `several ${t.platformName} build profiles fit, and ${obvious.rel} was taken. Choose another one with --profile`,
    };
  if (fit.length)
    return {
      error: `several ${t.platformName} build profiles, choose one with --profile: ${fit.map((p) => p.rel).join(", ")}`,
    };
  return {
    error: `the project has no ${t.platformName} build profile, and Unity's command line needs one: in Unity, File > Build Profiles > Add Build Profile > ${t.platformName}`,
  };
}

/** The player's file name, from the product name. */
export function productName(settings) {
  const raw = /^ {2}productName: (.*?)\r?$/m.exec(settings)?.[1] ?? "";
  let name = raw.replace(/^'(.*)'$/, "$1").replaceAll("''", "'");
  if (/^".*"$/.test(raw))
    try {
      name = JSON.parse(raw.replace(/\\x([0-9a-f]{2})/gi, "\\u00$1")); // YAML's short form
    } catch {
      /* keep the raw text */
    }
  return (
    name
      .replace(/[<>:"/\\|?*\p{Cc}]/gu, "")
      .replace(/[. ]+$/, "")
      .trim() || "Game"
  );
}

/** Is this a development build? */
export const isDevelopment = (text) => field(text, "m_Development") === "1";

/** The text with the Android format set, or null when a setting is not there exactly once. */
export function withAndroidFormat(text, bundle) {
  let out = text;
  for (const [name, value] of [
    ["m_BuildAppBundle", bundle ? 1 : 0],
    ["m_ExportAsGoogleAndroidProject", 0],
  ]) {
    const re = new RegExp(`^( *${name}: )\\d+`, "gm");
    if ((out.match(re) ?? []).length !== 1) return null;
    out = out.replace(re, (_all, key) => key + value);
  }
  return out;
}

/** Set the Android format in the build COPY's profile -> an error text, or null. */
export function setAndroidFormat(copy, rel, bundle) {
  const file = path.join(copy, rel);
  const next = withAndroidFormat(readFileSync(file, "utf8"), bundle);
  if (next == null) return `cannot read the Android settings in ${rel}`;
  writeFileSync(file, next);
  return null;
}
