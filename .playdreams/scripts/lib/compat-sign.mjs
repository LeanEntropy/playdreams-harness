// compat-sign — the Ed25519 envelope around the tool-compat policy. node:crypto only (zero-dep).
//   envelope  { format: "pd-compat-envelope/1", alg: "ed25519", keyId, sig, doc }
//   sig       base64 Ed25519 signature over the UTF-8 bytes of canonical(doc): JSON with every
//             object's keys sorted and no whitespace. The WHOLE doc is signed, so a block a client
//             does not know yet (a future models.* block) still verifies; the reader then drops it.
//   keys      .playdreams/compat-keys.json { keys: [{ keyId, alg: "ed25519", publicKey }] }, the
//             public key as base64url of the raw 32 bytes (JWK "x"). Rotating keys is a release.
//   private   base64 PKCS#8 DER, held ONLY in the owner's local .env and the canary publish job's
//             secret (HARNESS_COMPAT_SIGNING_KEY). Nothing here ever writes one to disk.
import crypto from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";

export const ENVELOPE_FORMAT = "pd-compat-envelope/1";
export const KEYS_FILE = ".playdreams/compat-keys.json";
export const KEY_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RAW_KEY = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url, no padding

/** Deterministic JSON: sorted keys, no whitespace; equal to canonical(JSON.parse(JSON.stringify(v))). */
export function canonical(v) {
  if (Array.isArray(v))
    return `[${v.map((x) => (x === undefined ? "null" : canonical(x))).join(",")}]`;
  if (v && typeof v === "object") {
    const keys = Object.keys(v)
      .filter((k) => v[k] !== undefined && typeof v[k] !== "function")
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

export const publicKeyFromRaw = (x) =>
  crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" });

export const privateKeyFrom = (b64) =>
  crypto.createPrivateKey({
    key: Buffer.from(String(b64).trim(), "base64"),
    format: "der",
    type: "pkcs8",
  });

/** A fresh key pair as text: { privateKey: base64 PKCS#8 DER, publicKey: base64url raw }. */
export function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicKey: publicKey.export({ format: "jwk" }).x,
  };
}

/** The bundled public keys by keyId (a Map of KeyObjects). Malformed entries are dropped; never throws. */
export function loadKeys(root, { fs = nodeFs, file = KEYS_FILE } = {}) {
  const out = new Map();
  try {
    const doc = JSON.parse(fs.readFileSync(nodePath.join(root, file), "utf8").replace(/^﻿/, ""));
    for (const k of Array.isArray(doc?.keys) ? doc.keys : []) {
      if (!KEY_ID.test(k?.keyId ?? "") || k?.alg !== "ed25519" || !RAW_KEY.test(k?.publicKey ?? ""))
        continue;
      try {
        out.set(k.keyId, publicKeyFromRaw(k.publicKey));
      } catch {
        /* not a valid point: dropped */
      }
    }
  } catch {
    /* no keys file: nothing verifies, every remote document is ignored (fail open to bundled) */
  }
  return out;
}

/** True once a pin file lists any entry. A missing file or an empty `keys` list declares none. A
 * file that lists entries (valid or not) or cannot be parsed counts as declared, so a corrupted pin
 * fails closed instead of reading as "no keys". (update-release.mjs: signing dormant until pinned.) */
export function pinsDeclared(root, { fs = nodeFs, file = KEYS_FILE } = {}) {
  let text;
  try {
    text = fs.readFileSync(nodePath.join(root, file), "utf8");
  } catch {
    return false;
  }
  try {
    const doc = JSON.parse(text.replace(/^﻿/, ""));
    return !(Array.isArray(doc?.keys) && doc.keys.length === 0);
  } catch {
    return true;
  }
}

/** Sign `doc` (its keyId field is set to `keyId`). Returns the envelope. */
export function signDoc(doc, { keyId, privateKey }) {
  if (!KEY_ID.test(keyId ?? "")) throw new Error(`bad key id: ${keyId}`);
  const key = typeof privateKey === "string" ? privateKeyFrom(privateKey) : privateKey;
  const body = { ...doc, keyId };
  const sig = crypto.sign(null, Buffer.from(canonical(body), "utf8"), key).toString("base64");
  return { format: ENVELOPE_FORMAT, alg: "ed25519", keyId, sig, doc: body };
}

/** Detached signature record for a doc written as a plain file (the bundled snapshot). */
export function signatureOf(doc, opts) {
  const { format, alg, keyId, sig } = signDoc(doc, opts);
  return { format, alg, keyId, sig };
}

/**
 * Verify an envelope against `keys`. { ok:true, doc, keyId } or { ok:false, reason }. The doc's own
 * keyId (when set) must name the signing key. Never throws.
 */
export function verifyEnvelope(env, keys) {
  try {
    if (!env || typeof env !== "object" || Array.isArray(env)) return no("not an envelope");
    if (env.format !== ENVELOPE_FORMAT) return no(`unknown envelope format ${env.format}`);
    if (env.alg !== "ed25519") return no(`unknown algorithm ${env.alg}`);
    const key = typeof env.keyId === "string" && keys?.get?.(env.keyId);
    if (!key) return no(`unknown key ${env.keyId}`);
    const doc = env.doc;
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return no("no document");
    if (doc.keyId != null && doc.keyId !== env.keyId)
      return no("document keyId differs from the signing key");
    if (typeof env.sig !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(env.sig))
      return no("bad signature");
    const ok = crypto.verify(
      null,
      Buffer.from(canonical(doc), "utf8"),
      key,
      Buffer.from(env.sig, "base64"),
    );
    return ok ? { ok: true, doc, keyId: env.keyId } : no("bad signature");
  } catch (e) {
    return no(`verify failed: ${e?.message ?? e}`);
  }
}

const no = (reason) => ({ ok: false, reason });
