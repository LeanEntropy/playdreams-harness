// The signed tool-compat policy (external tool currency plan §2.2, migration 007).
//   GET  /compat  public; the highest-serial stored envelope whose signature still verifies against
//                 COMPAT_PUBLIC_KEYS, exactly as published (404 when none).
//   POST /compat  owner/canary only (COMPAT_PUBLISH_KEY, a wrangler secret, separate from the
//                 ingest and report keys). The Ed25519 signature over the canonical doc bytes is
//                 VERIFIED here against COMPAT_PUBLIC_KEYS (a wrangler secret holding the same
//                 { keys: [...] } as .playdreams/compat-keys.json; unknown keyId = refused) before
//                 anything is stored, so a leaked publish key alone cannot push a junk doc with a
//                 huge serial and block every later real publish. Stored when its serial (a safe
//                 integer) is above every stored one, in ONE conditional INSERT (atomic).
// Clients still verify independently against their bundled keys; the Worker never signs.

export const COMPAT_MAX_BYTES = 512 * 1024;
export const ENVELOPE_FORMAT = "pd-compat-envelope/1";
const KEY_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RAW_KEY = /^[A-Za-z0-9_-]{43}$/;

const json = (obj, status = 200, headers = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

/** Same bytes as .playdreams/scripts/lib/compat-sign.mjs canonical(): sorted keys, no whitespace. */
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

/** Envelope shape problems, or null. */
export function envelopeProblem(env) {
  if (!env || typeof env !== "object" || Array.isArray(env)) return "not an envelope";
  if (env.format !== ENVELOPE_FORMAT) return "unknown envelope format";
  if (env.alg !== "ed25519") return "unknown algorithm";
  if (typeof env.keyId !== "string" || !KEY_ID.test(env.keyId)) return "bad keyId";
  if (typeof env.sig !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(env.sig)) return "bad sig";
  const doc = env.doc;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return "no doc";
  if (!Number.isSafeInteger(doc.serial) || doc.serial < 1)
    return "doc.serial is not a positive safe integer";
  if (doc.keyId != null && doc.keyId !== env.keyId) return "doc.keyId differs from the signing key";
  if (!doc.tools || typeof doc.tools !== "object") return "doc.tools missing";
  return null;
}

/** COMPAT_PUBLIC_KEYS → Map keyId → raw base64url key. Malformed entries dropped; never throws. */
export function publicKeys(env) {
  const out = new Map();
  try {
    const parsed = JSON.parse(env.COMPAT_PUBLIC_KEYS || "{}");
    for (const k of Array.isArray(parsed) ? parsed : (parsed.keys ?? []))
      if (KEY_ID.test(k?.keyId ?? "") && k?.alg === "ed25519" && RAW_KEY.test(k?.publicKey ?? ""))
        out.set(k.keyId, k.publicKey);
  } catch {
    /* unset or not JSON: no key verifies */
  }
  return out;
}

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Does the envelope's signature verify against `keys`? Never throws. */
export async function signatureValid(envelope, keys) {
  try {
    const x = keys.get(envelope.keyId);
    if (!x) return false;
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "OKP", crv: "Ed25519", x },
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const data = new TextEncoder().encode(canonical(envelope.doc));
    return await crypto.subtle.verify({ name: "Ed25519" }, key, b64(envelope.sig), data);
  } catch {
    return false;
  }
}

export async function getCompat(env) {
  const keys = publicKeys(env);
  const { results } = await env.DB.prepare(
    "SELECT envelope FROM compat_policy ORDER BY serial DESC LIMIT 20",
  ).all();
  for (const row of results ?? []) {
    let envelope;
    try {
      envelope = JSON.parse(row.envelope);
    } catch {
      continue;
    }
    if (!envelopeProblem(envelope) && (await signatureValid(envelope, keys)))
      return new Response(row.envelope, {
        status: 200,
        headers: { "content-type": "application/json", "cache-control": "public, max-age=300" },
      });
  }
  return json({ error: "no policy published" }, 404);
}

export async function postCompat(req, env) {
  const text = await req.text();
  if (text.length > COMPAT_MAX_BYTES) return json({ error: "too large" }, 413);
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    return json({ error: "not JSON" }, 400);
  }
  const problem = envelopeProblem(envelope);
  if (problem) return json({ error: problem }, 400);
  const keys = publicKeys(env);
  if (!keys.size) return json({ error: "COMPAT_PUBLIC_KEYS is not configured" }, 503);
  if (!keys.has(envelope.keyId)) return json({ error: `unknown key ${envelope.keyId}` }, 400);
  if (!(await signatureValid(envelope, keys))) return json({ error: "bad signature" }, 400);
  const serial = envelope.doc.serial;
  const at = new Date().toISOString();
  const r = await env.DB.prepare(
    "INSERT INTO compat_policy (serial, envelope, published_at) SELECT ?, ?, ? WHERE ? > COALESCE((SELECT max(serial) FROM compat_policy), 0)",
  )
    .bind(serial, JSON.stringify(envelope), at, serial)
    .run();
  if (Number(r?.meta?.changes ?? 0) !== 1) {
    const top = await env.DB.prepare("SELECT max(serial) s FROM compat_policy").first();
    return json({ error: "serial not above the stored policy", stored: top?.s ?? null }, 409);
  }
  return json({ ok: true, serial, publishedAt: at });
}
