// GET /compat (public) and POST /compat (publish key + a VERIFIED Ed25519 signature, atomic, refuses
// a serial at or below the stored one), over node:sqlite with schema.sql and migration 007.
import assert from "node:assert/strict";
import { test } from "node:test";
import { generateKeyPair, signDoc } from "../../../scripts/lib/compat-sign.mjs";
import { LEGACY_SCHEMA, makeDb, readSql, sqliteAvailable, fakePdAuth, limiters } from "./worker-d1-shim.test-helper.mjs";
import worker from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const K = generateKeyPair();
const OTHER = generateKeyPair();
const PUBLIC = JSON.stringify({ keys: [{ keyId: "pd-compat-1", alg: "ed25519", publicKey: K.publicKey }] });
const env = (DB, extra = {}) => ({
  DB,
  INGEST_KEY: "ik",
  SENDER_SALT: "salt",
  LEGACY_INGEST: "on",
  PD_AUTH: fakePdAuth(),
  REPORT_KEY: "rk",
  COMPAT_PUBLISH_KEY: "pk",
  COMPAT_PUBLIC_KEYS: PUBLIC,
  ...limiters(DB),
  ...extra,
});
const doc = (serial) => ({ serial, tools: { context7: { min: "3.2.3" } } });
const envelope = (serial, privateKey = K.privateKey, keyId = "pd-compat-1") =>
  signDoc(doc(serial), { keyId, privateKey });
const post = (e, body, token = "pk") =>
  worker.fetch(
    new Request("https://t/compat", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    e,
  );
const get = (e) => worker.fetch(new Request("https://t/compat"), e);
const stored = (e) => e.DB.raw.prepare("SELECT max(serial) s FROM compat_policy").get().s;
const fresh = () => env(makeDb(readSql("schema.sql")));

test("GET is public: 404 before any publish, then the newest envelope byte-for-byte", { skip }, async () => {
  const e = fresh();
  assert.equal((await get(e)).status, 404);
  assert.equal((await post(e, envelope(2))).status, 200);
  const res = await get(e);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), envelope(2));
});

test("POST needs the publish key; the ingest and report keys do not work", { skip }, async () => {
  const e = fresh();
  for (const t of ["", "ik", "rk", "nope"]) assert.equal((await post(e, envelope(1), t)).status, 401);
  assert.equal((await post({ ...e, COMPAT_PUBLISH_KEY: undefined }, envelope(1), "")).status, 401);
});

test("a leaked publish key cannot block the channel: unsigned, forged, unknown-key posts are refused", { skip }, async () => {
  const e = fresh();
  assert.equal((await post(e, envelope(3))).status, 200);
  const huge = 2 ** 53 - 1;
  const forged = envelope(huge, OTHER.privateKey); // right keyId, wrong key
  assert.equal((await post(e, forged)).status, 400);
  const unsigned = { ...envelope(huge), sig: "AAAA" };
  assert.equal((await post(e, unsigned)).status, 400);
  const tampered = { ...envelope(4), doc: { ...doc(huge), keyId: "pd-compat-1" } };
  assert.match((await (await post(e, tampered)).json()).error, /bad signature/);
  const unknown = envelope(huge, OTHER.privateKey, "pd-other");
  assert.match((await (await post(e, unknown)).json()).error, /unknown key/);
  assert.equal((await post(e, envelope(2 ** 60))).status, 400, "an unsafe integer serial is refused");
  assert.equal(stored(e), 3, "the stored max serial is unchanged");
  assert.equal((await post(e, envelope(4))).status, 200, "real publishes still land");
});

test("no COMPAT_PUBLIC_KEYS configured: every publish is refused (503), nothing stored", { skip }, async () => {
  const e = env(makeDb(readSql("schema.sql")), { COMPAT_PUBLIC_KEYS: undefined });
  assert.equal((await post(e, envelope(1))).status, 503);
  assert.equal(stored(e), null);
});

test("GET serves the highest row that still verifies (a key dropped from the var stops serving)", { skip }, async () => {
  const e = fresh();
  assert.equal((await post(e, envelope(5))).status, 200);
  e.DB.raw
    .prepare("INSERT INTO compat_policy (serial, envelope, published_at) VALUES (?,?,?)")
    .run(99, JSON.stringify({ ...envelope(99), sig: "AAAA" }), "x");
  assert.equal((await (await get(e)).json()).doc.serial, 5);
  assert.equal((await get({ ...e, COMPAT_PUBLIC_KEYS: "{}" })).status, 404);
});

test("a serial at or below the stored one is refused (409) and the stored policy stays", { skip }, async () => {
  const e = fresh();
  assert.equal((await post(e, envelope(5))).status, 200);
  const same = await post(e, envelope(5));
  assert.equal(same.status, 409);
  assert.equal((await same.json()).stored, 5);
  assert.equal((await post(e, envelope(3))).status, 409);
  assert.equal((await post(e, envelope(6))).status, 200);
  assert.equal((await (await get(e)).json()).doc.serial, 6);
});

test("racing publishes of one serial: exactly one lands", { skip }, async () => {
  const e = fresh();
  const codes = await Promise.all([post(e, envelope(4)), post(e, envelope(4)), post(e, envelope(4))]);
  assert.deepEqual(codes.map((r) => r.status).sort(), [200, 409, 409]);
});

test("junk is refused before storage: not JSON, wrong format, no serial, too large", { skip }, async () => {
  const e = fresh();
  assert.equal((await post(e, "{nope")).status, 400);
  assert.equal((await post(e, { ...envelope(1), format: "x" })).status, 400);
  assert.equal((await post(e, { ...envelope(1), doc: { tools: {} } })).status, 400);
  assert.equal((await post(e, { ...envelope(1), sig: "not base64!" })).status, 400);
  assert.equal((await post(e, "x".repeat(600 * 1024))).status, 413);
  assert.equal((await get(e)).status, 404);
});

test("migration 007 applies to the live shape (idempotent) and serves", { skip }, async () => {
  const sql = readSql("migrations/007-compat.sql");
  const e = env(makeDb(LEGACY_SCHEMA, sql, sql));
  assert.equal((await post(e, envelope(1))).status, 200);
  assert.equal((await get(e)).status, 200);
});
