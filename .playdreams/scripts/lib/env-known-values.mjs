// The known-value matcher (studio Keys plan G3): the SECOND line behind keeping values out at the
// source. It holds, in memory only, every value a model must never see: each secret, custom, path-
// or URL-kind value of 8+ characters from every layer resolveEnv reads (project .env, .env.local,
// the main checkout pair, fallback roots, the publisher file), the publisher path itself, the OS
// values of registered secret keys and of every name those files declare, the PD key file's token,
// and the path candidates this process detected for the Keys page. redact() swaps each one (raw and
// JSON-escaped: Windows backslashes double inside JSON) for [REDACTED:KEY_NAME]. The set rebuilds
// when a layer file's mtime or size changes (an edit from another process) and on invalidate().
// It is never written, logged or cached anywhere. Values under 8 characters (ports, switches, a
// 4-character mask tail) are below its floor on purpose: those stay out by construction.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { isRegistered, kindOf } from "./env-catalogue.mjs";
import { canonicalName, isSecretKey, SECRET_KEYS } from "./env-keys.mjs";
import { parseEnvText, resolveEnv } from "./env-layers.mjs";
import { keyFilePath, readKeyFile } from "./pd-key-file.mjs";

export const MIN_LEN = 8;
const PUBLISHER_VAR = "PUBLISHER_ENV_FILE";

// Detected candidates (Keys page Detect), this process only, replaced per detect; never persisted.
const detected = new Map();
let detectedGen = 0;
/** Hold the paths a detect answered ({ [key]: [{ path }] }) until the next detect of that key. */
export function rememberDetected(candidates) {
  for (const [key, list] of Object.entries(candidates ?? {}))
    detected.set(
      key,
      (Array.isArray(list) ? list : []).map((c) => c?.path).filter((p) => typeof p === "string"),
    );
  detectedGen++;
}
/** Drop every held candidate (tests; a page session ending). */
export function forgetDetected() {
  detected.clear();
  detectedGen++;
}

/** A value of `key` the matcher guards: secret, custom (unregistered), path or URL kind. */
export function guardedKey(key) {
  if (key === PUBLISHER_VAR) return true;
  if (isSecretKey(key) || !isRegistered(canonicalName(key))) return true;
  const kind = kindOf(canonicalName(key));
  return kind === "path" || kind === "url";
}

function readVars(fs, path) {
  try {
    return parseEnvText(fs.readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

// The layer files to read: resolveEnv's own list, or (a broken publisher file) the project pair.
function layerFiles({ root, fs, pathCtx }) {
  try {
    const r = resolveEnv({ root, osEnv: {}, fs, pathCtx, warn: () => {} });
    const files = r.layers.filter((l) => l.path).map((l) => l.path);
    return { files, publisherFile: r.publisherFile };
  } catch {
    const abs = nodePath.resolve(root);
    return { files: [nodePath.join(abs, ".env"), nodePath.join(abs, ".env.local")] };
  }
}

function collect({ root, osEnv, fs, keyFile, pathCtx }) {
  const values = new Map();
  const add = (name, v) => {
    if (typeof v !== "string" || v.length < MIN_LEN || values.has(v)) return;
    values.set(v, name);
  };
  const { files, publisherFile } = layerFiles({ root, fs, pathCtx });
  const declared = new Set();
  for (const f of files) {
    const vars = readVars(fs, f);
    if (!vars) continue;
    for (const [k, v] of Object.entries(vars)) {
      declared.add(k);
      if (guardedKey(k)) add(k, v);
    }
  }
  if (publisherFile) add(PUBLISHER_VAR, publisherFile);
  for (const k of new Set([...SECRET_KEYS, ...declared])) if (guardedKey(k)) add(k, osEnv?.[k]);
  const kf = readKeyFile(keyFile);
  add("PLAYDREAMS_MCP_TOKEN", kf?.key);
  add("PLAYDREAMS_MCP_TOKEN", kf?.trial_pending);
  for (const [k, paths] of detected) for (const p of paths) add(k, p);
  // Longest first, so a value that contains another is replaced whole.
  const pairs = [];
  // Raw, JSON-escaped and escaped twice (a JSON string inside a result that is serialized again).
  const esc = (s) => JSON.stringify(s).slice(1, -1);
  for (const [v, name] of values)
    for (const form of new Set([v, esc(v), esc(esc(v))])) pairs.push([form, name]);
  pairs.sort((a, b) => b[0].length - a[0].length);
  return { pairs, files: [...files, keyFile].filter(Boolean) };
}

function stamp(fs, files) {
  return files
    .map((f) => {
      try {
        const s = fs.statSync(f);
        return `${s.mtimeMs}:${s.size}`;
      } catch {
        return "-";
      }
    })
    .join("|");
}

/**
 * createKnownValues({ root, osEnv, fs, keyFile, pathCtx }) -> { redact(x), contains(text),
 * invalidate() }. `osEnv` is the OS env before any .env load when the caller has that snapshot.
 */
export function createKnownValues({
  root = ".",
  osEnv = process.env,
  fs = nodeFs,
  keyFile = keyFilePath({ env: osEnv }),
  pathCtx,
} = {}) {
  let built = null;
  let sig = null;
  const current = () => {
    const s = built ? `${stamp(fs, built.files)}#${detectedGen}` : null;
    if (!built || s !== sig) {
      built = collect({ root, osEnv, fs, keyFile, pathCtx });
      sig = `${stamp(fs, built.files)}#${detectedGen}`;
    }
    return built.pairs;
  };
  const redactText = (s, pairs) => {
    let out = s;
    for (const [v, name] of pairs)
      if (out.includes(v)) out = out.split(v).join(`[REDACTED:${name}]`);
    return out;
  };
  const walk = (x, pairs) => {
    if (typeof x === "string") return redactText(x, pairs);
    if (Array.isArray(x)) return x.map((e) => walk(e, pairs));
    if (x && typeof x === "object") {
      const o = {};
      for (const [k, v] of Object.entries(x)) o[k] = walk(v, pairs);
      return o;
    }
    return x;
  };
  return {
    /** A deep copy of `x` with every known value replaced; non-objects pass through. */
    redact(x) {
      const pairs = current();
      return pairs.length ? walk(x, pairs) : x;
    },
    /** The key name of the first known value `text` carries, or null. */
    contains(text) {
      if (typeof text !== "string" || !text) return null;
      for (const [v, name] of current()) if (text.includes(v)) return name;
      return null;
    },
    invalidate() {
      built = null;
    },
  };
}
