// compat-policy — which policy document a client uses, and the scheduler's `policy` job.
//   bundled  .playdreams/tool-compat.json — ships with the harness; trusted as code; the floor.
//   remote   GET /compat on the telemetry Worker: a signed envelope (lib/compat-sign.mjs), cached
//            verbatim in .playdreams/var/state/tool-compat-remote.json by the detached refresh child.
// Acceptance (design §2.2): a remote document is used only when its signature verifies against a
// bundled key (by keyId), it passes the shape check, and its serial is above both the cached and
// the bundled copy (lower = a rollback attempt, rejected). Unknown tool ids, fields and blocks are
// dropped later by the readers (tool-compat sanitizePolicy, codex-models sanitizeModelsPolicy), so a
// newer document with a block this client does not know still applies. Invalid or unreachable → the
// cache, then the bundled copy. Always fails open; no key configured → bundled only, no fetch.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { loadKeys, verifyEnvelope } from "./compat-sign.mjs";
import { PD_TELEMETRY_ORIGIN } from "./pd-origins.mjs";

export const BUNDLED_FILE = ".playdreams/tool-compat.json";
export const REMOTE_CACHE = `${STATE_DIR}/tool-compat-remote.json`;
export const COMPAT_URL = `${PD_TELEMETRY_ORIGIN}/compat`;
export const MAX_BYTES = 512 * 1024;
const OS = ["linux", "windows", "macos"];
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string";

const readJson = (fs, p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
};

/**
 * The shape check (the schema's known parts, zero-dep). A KNOWN field of the wrong type fails the
 * document; an UNKNOWN field or block is allowed here and dropped by the readers. [] = passes.
 */
export function shapeProblems(doc) {
  const p = [];
  if (!isObj(doc)) return ["document is not an object"];
  if (!Number.isSafeInteger(doc.serial) || doc.serial < 0)
    p.push("serial is not a non-negative integer");
  if (doc.generatedAt != null && !isStr(doc.generatedAt)) p.push("generatedAt is not a string");
  if (doc.keyId != null && !isStr(doc.keyId)) p.push("keyId is not a string");
  if (doc.defaults != null) {
    const a = doc.defaults?.minReleaseAgeDays;
    if (!isObj(doc.defaults) || (a != null && !(Number.isFinite(a) && a >= 0)))
      p.push("defaults is malformed");
  }
  if (doc.models != null && !isObj(doc.models)) p.push("models is not an object");
  if (!isObj(doc.tools)) return [...p, "tools is not an object"];
  for (const [id, t] of Object.entries(doc.tools)) {
    const bad = (f) => p.push(`tools.${id}.${f} is malformed`);
    if (!isObj(t)) {
      p.push(`tools.${id} is not an object`);
      continue;
    }
    if (t.min != null && !isStr(t.min)) bad("min");
    if (t.note != null && !isStr(t.note)) bad("note");
    if (
      t.minReleaseAgeDays != null &&
      !(Number.isFinite(t.minReleaseAgeDays) && t.minReleaseAgeDays >= 0)
    )
      bad("minReleaseAgeDays");
    const arr = (f, okItem) => {
      if (t[f] == null) return;
      if (!Array.isArray(t[f]) || !t[f].every((x) => isObj(x) && okItem(x))) bad(f);
    };
    arr(
      "verified",
      (v) =>
        isStr(v.version) && OS.includes(v.os) && Array.isArray(v.checks) && v.checks.every(isStr),
    );
    arr(
      "knownBad",
      (k) =>
        isStr(k.range) &&
        (k.os === "*" || OS.includes(k.os)) &&
        isStr(k.capability) &&
        isStr(k.reason),
    );
    arr("pairs", (x) => isStr(x.with) && ["same-major", "same-minor"].includes(x.rule));
  }
  return p;
}

/** Accept a remote envelope: signature, shape, and serial strictly above `floorSerial`. Never throws. */
export function acceptRemote(envelope, { keys, floorSerial = 0 }) {
  const v = verifyEnvelope(envelope, keys);
  if (!v.ok) return v;
  const problems = shapeProblems(v.doc);
  if (problems.length) return { ok: false, reason: `schema: ${problems.slice(0, 3).join("; ")}` };
  if (v.doc.serial <= floorSerial)
    return { ok: false, reason: `serial ${v.doc.serial} is not above ${floorSerial}`, stale: true };
  return { ok: true, doc: v.doc, keyId: v.keyId };
}

const bundledDoc = (root, fs) => readJson(fs, nodePath.join(root, BUNDLED_FILE));
const serialOf = (doc) => (Number.isInteger(doc?.serial) ? doc.serial : 0);

/** The cached remote document when it still verifies and beats the bundled serial, else null. */
export function cachedRemote(root, { fs = nodeFs, keys = loadKeys(root, { fs }), bundled } = {}) {
  if (!keys.size) return null;
  const cache = readJson(fs, nodePath.join(root, REMOTE_CACHE));
  const floor = serialOf(bundled === undefined ? bundledDoc(root, fs) : bundled);
  const r = acceptRemote(cache?.envelope, { keys, floorSerial: floor });
  return r.ok ? r.doc : null;
}

/**
 * The policy document to apply: { doc, source: "remote"|"bundled", serial }. Raw (unsanitized): each
 * reader keeps only what it understands. Banner-safe: file reads and one signature check, no network.
 */
export function effectivePolicyDoc(root, { fs = nodeFs } = {}) {
  const bundled = bundledDoc(root, fs);
  try {
    const remote = cachedRemote(root, { fs, bundled });
    if (remote) return { doc: remote, source: "remote", serial: remote.serial };
  } catch {
    /* fail open to the bundled copy */
  }
  return { doc: bundled ?? {}, source: "bundled", serial: serialOf(bundled) };
}

async function fetchText(url, { fetchFn, timeoutMs }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      headers: { Accept: "application/json", "User-Agent": "playdreams-harness-tool-currency" },
      signal: ctrl.signal,
    });
    if (res?.status === 404) return { missing: true };
    if (!res?.ok) throw new Error(`HTTP ${res?.status} for ${url}`);
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new Error(`policy document over ${MAX_BYTES} bytes`);
    return { text };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The scheduler's `policy` job (detached child only). Fetch, verify, write the cache atomically.
 * Throws on unreachable / invalid (the scheduler records it and retries in 1 h; readers keep the
 * cache, then bundled). The cache is never overwritten by a document that fails acceptance.
 */
export async function policyJob(
  root,
  {
    fetchFn = globalThis.fetch,
    url,
    env = process.env,
    timeoutMs = 30_000,
    now = Date.now(),
    fs = nodeFs,
  } = {},
) {
  const keys = loadKeys(root, { fs });
  if (!keys.size) return { skipped: "no policy key configured (bundled policy only)" };
  const got = await fetchText(url ?? (env.HARNESS_COMPAT_URL || COMPAT_URL), {
    fetchFn,
    timeoutMs,
  });
  if (got.missing) return { skipped: "no remote policy published yet" };
  let envelope;
  try {
    envelope = JSON.parse(got.text);
  } catch {
    throw new Error("remote policy is not JSON");
  }
  const bundled = bundledDoc(root, fs);
  const cached = cachedRemote(root, { fs, keys, bundled });
  const floor = Math.max(serialOf(bundled), serialOf(cached));
  const r = acceptRemote(envelope, { keys, floorSerial: floor });
  if (!r.ok) {
    // Same serial as what we already apply: nothing new, not an attack.
    if (r.stale && envelope?.doc?.serial === floor) return { unchanged: true, serial: floor };
    throw new Error(`remote policy rejected: ${r.reason}`);
  }
  const p = nodePath.join(root, REMOTE_CACHE);
  fs.mkdirSync(nodePath.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(
    tmp,
    `${JSON.stringify({ fetchedAt: new Date(now).toISOString(), envelope })}\n`,
  );
  fs.renameSync(tmp, p);
  return { serial: r.doc.serial, keyId: r.keyId };
}
