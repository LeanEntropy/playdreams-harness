// THE ENGINE VERSION IS ATTACHED TO ITS ENGINE. config.json keeps `engineVersions: { <engine>:
// <version> }` and the ACTIVE version is engineVersions[config.engine]; every reader and writer of the
// config version goes through this module. A legacy top-level `engineVersion` string is still read
// for one release window: used when it is valid for the project's engine, otherwise no version
// (a web project carrying Godot's "4.7" reads null; there is no default). Writers set only their
// own engine's entry and drop the legacy key (folding it under the engine it belonged to).
//
// A MINIMUM PER ENGINE, NEVER A MAXIMUM (owner's rule). A version is valid when it parses for its
// engine and is at or above FLOOR; it is `tested` when the shipped TESTED list holds it, otherwise
// `untested-forward` — accepted and labelled, never refused, a new major included (Godot 5, Unity 7,
// phaser-5). Below the floor is the only semantic refusal. Comparison is numeric (4.10 > 4.9).
// TESTED changes only in a release; one project promotes a version for itself with /upgrade-engine,
// which writes VERIFIED_REL.
//
// LEAF module: node builtins only, so install-into, engine-switch and the hooks import it freely.
import nodeFs from "node:fs";
import nodePath from "node:path";

export const FLOOR = Object.freeze({ godot: "4.6", unity: "6", web: "phaser-4" });
export const TESTED = Object.freeze({
  godot: Object.freeze(["4.6", "4.7", "4.8"]),
  unity: Object.freeze(["6"]),
  web: Object.freeze(["phaser-4"]),
});
// Back-compat name: an older copy of a consumer may still import it. It is the TESTED list now.
export const ENGINE_VERSIONS = TESTED;
export const VERIFIED_REL = ".playdreams/var/state/engine-verified.json";
const LABELS = Object.freeze({ godot: "Godot", unity: "Unity", web: "Phaser" });
const SHAPES = Object.freeze({ godot: "4.7", unity: "6", web: "phaser-4" });
const GODOT_RULES =
  ".playdreams/mcp-servers/godot-game-engineering/resources/validation-rules.json";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const known = (engine) => Object.hasOwn(FLOOR, String(engine));
export const isKnownEngine = (engine) => known(engine);
const NUM = "(0|[1-9]\\d*)";
const GODOT_RE = new RegExp(`^${NUM}\\.${NUM}$`);
const UNITY_RE = new RegExp(`^${NUM}$`);
// A patch release ("4.7.1") compares by its major.minor; a bare/wildcard major ("3", "3.x") is a
// legacy shape — below the floor when its major is, otherwise ambiguous ("4.x") and so invalid.
const GODOT_PATCH_RE = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}$`);
const GODOT_MAJOR_RE = new RegExp(`^${NUM}(?:\\.[xX*])?$`);
const UNITY_EDITOR_RE = /^(\d+)\.(\d+)\.(\d+)[abfp]\d+(?:c\d+)?$/;
// A year version ("2022.3") or a pre-year editor version ("5.6.7f1"): recognised only to classify it
// below the floor.
const UNITY_LEGACY_RE = /^(\d+)(?:\.\d+){1,2}(?:[abfp]\d+(?:c\d+)?)?$/;
const isUnityYear = (n) => n >= 1000 && n < 6000;
const WEB_RE = new RegExp(`^phaser-${NUM}$`);

export class EngineVersionError extends Error {}

function cmpNums(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * A Unity `m_EditorVersion` → { key, minor, editorVersion } or null. 6000.7.1f1 → key "6",
 * minor "6.7"; a year version (2017–2023) → key "legacy-<year>", which is below the floor.
 */
export function normalizeUnityEditorVersion(raw) {
  const s = String(raw ?? "").trim();
  const m = UNITY_EDITOR_RE.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  if (isUnityYear(n)) return { key: `legacy-${n}`, minor: null, editorVersion: s };
  if (n >= 6000) {
    const major = Math.floor(n / 1000);
    return { key: String(major), minor: `${major}.${m[2]}`, editorVersion: s };
  }
  return null;
}

/** → { engine, key, nums, legacy } for a version of `engine`, or null when it does not parse. */
export function parseEngineVersion(engine, version) {
  if (!known(engine) || typeof version !== "string") return null;
  const v = version.trim();
  if (engine === "godot") {
    const m = GODOT_RE.exec(v) ?? GODOT_PATCH_RE.exec(v);
    if (m) return { engine, key: `${m[1]}.${m[2]}`, nums: [+m[1], +m[2]], legacy: false };
    const major = GODOT_MAJOR_RE.exec(v);
    const floorMajor = Number(FLOOR.godot.split(".")[0]);
    return major && +major[1] < floorMajor
      ? { engine, key: v, nums: [+major[1]], legacy: true }
      : null;
  }
  if (engine === "web") {
    const m = WEB_RE.exec(v);
    return m ? { engine, key: v, nums: [Number(m[1])], legacy: false } : null;
  }
  const legacy = /^legacy-(\d{4})$/.exec(v);
  if (legacy) return { engine, key: v, nums: [0], legacy: true };
  const ed = normalizeUnityEditorVersion(v);
  if (ed) return parseEngineVersion(engine, ed.key);
  const m = UNITY_RE.exec(v);
  const old = m ? null : UNITY_LEGACY_RE.exec(v);
  if (!m && !old) return null;
  const n = Number((m ?? old)[1]);
  if (isUnityYear(n)) return { engine, key: `legacy-${n}`, nums: [0], legacy: true };
  // Pre-year Unity (5.x) only in its full editor form: a bare "4.7" is a Godot value, not Unity 4.7.
  if (old)
    return n < Number(FLOOR.unity) && UNITY_EDITOR_RE.test(v)
      ? { engine, key: v, nums: [n], legacy: true }
      : null;
  return n < 1000 ? { engine, key: String(n), nums: [n], legacy: false } : null;
}

/** -1 / 0 / 1 for two versions of `engine`; null when either does not parse. Numeric, never textual. */
export function compareEngineVersions(engine, a, b) {
  const pa = parseEngineVersion(engine, a);
  const pb = parseEngineVersion(engine, b);
  return pa && pb ? cmpNums(pa.nums, pb.nums) : null;
}

/** The shipped TESTED list for `engine` (Godot: plus legacy validator `godot_version` entries at `root`). */
export function validVersionsFor(engine, { root, fsLike = nodeFs } = {}) {
  if (!known(engine)) return [];
  const out = [...TESTED[engine]];
  if (engine === "godot" && root) {
    try {
      const rules = JSON.parse(fsLike.readFileSync(nodePath.join(root, GODOT_RULES), "utf8"));
      for (const v of String(rules.godot_version ?? "").split(",")) {
        const t = v.trim();
        if (GODOT_RE.test(t) && !out.includes(t)) out.push(t);
      }
    } catch {
      /* no validator rules: the built-in set */
    }
  }
  return out;
}

/** "invalid" | "below-floor" | "tested" | "untested-forward" for `version` on `engine`. */
export function classifyVersion(engine, version, opts = {}) {
  const p = parseEngineVersion(engine, version);
  if (!p) return "invalid";
  if (p.legacy || cmpNums(p.nums, parseEngineVersion(engine, FLOOR[engine]).nums) < 0)
    return "below-floor";
  return validVersionsFor(engine, opts).includes(p.key) ? "tested" : "untested-forward";
}

/** True when `version`'s major is above every tested major (Godot 5, Unity 7, phaser-5). */
export function isNewMajor(engine, version) {
  const p = parseEngineVersion(engine, version);
  if (!p || p.legacy) return false;
  return TESTED[engine].every((t) => parseEngineVersion(engine, t).nums[0] < p.nums[0]);
}

export function isValidVersion(engine, version, opts = {}) {
  const c = classifyVersion(engine, version, opts);
  return c === "tested" || c === "untested-forward";
}

/** The refusal message for `version` on `engine` (names the floor, never a closed list). */
export function invalidVersionMessage(engine, version, _opts = {}) {
  if (!known(engine))
    return `[engine-version] unknown engine "${engine}" — known: ${Object.keys(FLOOR).join(", ")}`;
  const p = parseEngineVersion(engine, version);
  if (p)
    return `[engine-version] "${version}" is below the ${engine} minimum ${FLOOR[engine]} — any ${engine} version ≥ ${FLOOR[engine]} is accepted`;
  return `[engine-version] "${version}" is not a ${engine} version — ${engine} versions look like ${SHAPES[engine]} (minimum ${FLOOR[engine]})`;
}

/** The one-line label for an untested-forward version (banner / status), or "" when not untested. */
export function untestedNote(engine, version, opts = {}) {
  if (classifyVersion(engine, version, opts) !== "untested-forward") return "";
  const major = isNewMajor(engine, version)
    ? " — a new major version: expect breaking API changes"
    : "";
  const verify = engine === "godot" ? `; /upgrade-engine ${version} verifies it` : "";
  return `${LABELS[engine]} ${version} is newer than the harness has tested (tested: ${validVersionsFor(engine, opts).join(", ")}) — accepted${major}${verify}`;
}

/** The project's engine-verified record ({} when absent or unreadable). */
export function readVerified(root, { fsLike = nodeFs } = {}) {
  try {
    const v = JSON.parse(fsLike.readFileSync(nodePath.join(root, VERIFIED_REL), "utf8"));
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
}

/** True when this project verified `version` of `engine` (/upgrade-engine wrote a passing record). */
export function isProjectVerified(root, engine, version, { fsLike = nodeFs } = {}) {
  const rec = readVerified(root, { fsLike })?.[engine]?.[version];
  return isObj(rec) && Array.isArray(rec.checks) && rec.checks.length > 0;
}

/** Record that `version` passed `checks` in this project. Refuses an invalid or below-floor version. */
export function recordVerified(
  root,
  engine,
  version,
  checks,
  { fsLike = nodeFs, now = () => new Date().toISOString(), extra = {} } = {},
) {
  if (!isValidVersion(engine, version, { root, fsLike }))
    throw new EngineVersionError(invalidVersionMessage(engine, version));
  const cur = readVerified(root, { fsLike });
  const next = { ...cur, [engine]: { ...(isObj(cur[engine]) ? cur[engine] : {}) } };
  next[engine][version] = { at: now(), checks: [...checks], ...extra };
  const p = nodePath.join(root, VERIFIED_REL);
  fsLike.mkdirSync(nodePath.dirname(p), { recursive: true });
  fsLike.writeFileSync(p, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** Always null: there is no default version. Kept only so an older copy of a consumer still links. */
export function defaultVersionFor(_engine) {
  return null;
}

// The below-floor value `cfg` stores for `engine` (its own entry, else a same-engine legacy key), or
// null. Such a value is never silently dropped (review L1): readers warn, writers refuse.
function belowFloorStored(cfg, engine, opts) {
  const own = isObj(cfg?.engineVersions) ? cfg.engineVersions[engine] : undefined;
  if (isValidVersion(engine, own, opts)) return null; // a valid own entry outranks a legacy key
  const legacy = cfg?.engine === engine ? cfg?.engineVersion : undefined;
  for (const v of [own, legacy])
    if (typeof v === "string" && classifyVersion(engine, v, opts) === "below-floor") return v;
  return null;
}

// The project's active engine version (see the header), or null when the engine is unknown. A
// below-floor value is returned as stored with a warning (opts.warn, default stderr), never replaced.
export function activeEngineVersion(cfg, opts = {}) {
  const engine = cfg?.engine;
  const below = known(engine) ? belowFloorStored(cfg, engine, opts) : null;
  if (below) {
    (opts.warn ?? ((m) => console.error(m)))(invalidVersionMessage(engine, below));
    return below;
  }
  const stored = isObj(cfg?.engineVersions) ? cfg.engineVersions[engine] : undefined;
  if (typeof stored === "string" && stored !== "") return stored;
  const legacy = cfg?.engineVersion;
  if (!known(engine)) return typeof legacy === "string" && legacy !== "" ? legacy : null;
  return isValidVersion(engine, legacy, opts) ? legacy : null;
}

// The engine's own valid stored version, else a valid same-engine legacy value, else null. Throws
// EngineVersionError when the stored value is below the floor.
export function storedVersionFor(cfg, engine, opts = {}) {
  const below = belowFloorStored(cfg, engine, opts);
  if (below) throw new EngineVersionError(invalidVersionMessage(engine, below));
  const stored = isObj(cfg?.engineVersions) ? cfg.engineVersions[engine] : undefined;
  if (isValidVersion(engine, stored, opts)) return stored;
  if (cfg?.engine === engine && isValidVersion(engine, cfg?.engineVersion, opts))
    return cfg.engineVersion;
  return null;
}
/** Back-compat alias (there is no default any more): an older consumer may still import it. */
export const storedOrDefault = storedVersionFor;

// A copy of `cfg` with engineVersions[engine] = version, the legacy key folded under the engine it
// belonged to (when valid for it) and removed; key order kept (engineVersions takes the legacy key's
// place). Throws EngineVersionError for an invalid or below-floor version or an unknown engine.
export function setEngineVersion(cfg, engine, version, opts = {}) {
  if (!isValidVersion(engine, version, opts))
    throw new EngineVersionError(invalidVersionMessage(engine, version, opts));
  return placeVersions(cfg, engine, version, opts);
}

/** setEngineVersion for a non-null version; null → the legacy key folded/dropped, no entry added. */
export function withEngineVersion(cfg, engine, version, opts = {}) {
  if (version !== null) return setEngineVersion(cfg, engine, version, opts);
  if (!known(engine)) throw new EngineVersionError(invalidVersionMessage(engine, version));
  return placeVersions(cfg, engine, null, opts);
}
function placeVersions(cfg, engine, version, opts) {
  const src = isObj(cfg) ? cfg : {};
  const versions = isObj(src.engineVersions) ? { ...src.engineVersions } : {};
  const legacy = src.engineVersion;
  if (known(src.engine) && !versions[src.engine] && isValidVersion(src.engine, legacy, opts))
    versions[src.engine] = legacy;
  if (version !== null) versions[engine] = version;
  const out = {}; // engineVersions takes the first legacy/versions key's place (insertion order)
  for (const [k, v] of Object.entries(src))
    if (k === "engineVersion" || k === "engineVersions") out.engineVersions = versions;
    else out[k] = v;
  if (!Object.hasOwn(out, "engineVersions")) out.engineVersions = versions;
  return out;
}
// The neutral line when no version was found for `engine` (asks, or suggests the latest), or "".
const NO_VERSION = Object.freeze({
  godot:
    "no Godot version detected (no GODOT_BIN, no godot on PATH): install the latest Godot release and set GODOT_BIN in .env, or pass the version you will use.",
  unity:
    "no Unity version detected (no ProjectSettings/ProjectVersion.txt, no Unity editor at UNITY_EDITOR or in Unity Hub): open the project in the Unity editor you will use, or install the latest Unity release through Unity Hub, or pass the version you will use.",
  web: "no Phaser version detected (no phaser installed in the game's node_modules): run npm install phaser@latest in the game folder, or pass the version you will use.",
});
export const noVersionLine = (engine) =>
  known(engine)
    ? `[engine-version] ${NO_VERSION[engine]} The version stays unset; nothing was guessed.`
    : "";
