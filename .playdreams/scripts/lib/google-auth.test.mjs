import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import { getServiceAccountToken, loadServiceAccount, signJwt, TOKEN_URL } from "./google-auth.mjs";

const keyPair = () =>
  generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

const b64json = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

test("signJwt produces a verifiable RS256 token", () => {
  const { publicKey, privateKey } = keyPair();
  const scope = "https://www.googleapis.com/auth/analytics.readonly";
  const jwt = signJwt({ clientEmail: "sa@x.iam", privateKey, scope, nowSec: 1_700_000_000 });
  const parts = jwt.split(".");
  assert.equal(parts.length, 3);
  const ok = verify(
    "RSA-SHA256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    publicKey,
    Buffer.from(parts[2], "base64url"),
  );
  assert.equal(ok, true);
  assert.equal(b64json(parts[0]).alg, "RS256");
  const payload = b64json(parts[1]);
  assert.equal(payload.aud, TOKEN_URL);
  assert.equal(payload.exp - payload.iat, 3600);
  assert.equal(payload.scope, scope);
  assert.equal(payload.iss, "sa@x.iam");
});

test("getServiceAccountToken posts a jwt-bearer grant", async () => {
  const { privateKey } = keyPair();
  const file = JSON.stringify({ client_email: "sa@x.iam", private_key: privateKey });
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }), { status: 200 });
  };
  const tok = await getServiceAccountToken({
    saPath: "/fixture/sa.json",
    scope: "s",
    fetchFn,
    now: () => 1_000_000,
    readFileFn: () => file,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, TOKEN_URL);
  assert.equal(calls[0].init.method, "POST");
  assert.match(
    String(calls[0].init.body),
    /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer/,
  );
  assert.equal(tok.accessToken, "t");
  assert.equal(tok.expiresAt, 1_000_000 + 3600 * 1000);
});

test("loadServiceAccount error never echoes file content", () => {
  const file = JSON.stringify({ client_email: "x@y", note: "SECRET-MARKER" });
  assert.throws(
    () =>
      loadServiceAccount("/fixture/sa.json", {
        readFileFn: () => file,
        envVar: "GA4_SERVICE_ACCOUNT_JSON",
      }),
    (e) => {
      assert.doesNotMatch(e.message, /SECRET-MARKER/);
      assert.match(e.message, /GA4_SERVICE_ACCOUNT_JSON/);
      assert.match(e.message, /client_email\/private_key/);
      return true;
    },
  );
  // A file that is not JSON at all: JSON.parse's own message quotes the text, so it must not leak.
  assert.throws(
    () => loadServiceAccount("/fixture/sa.json", { readFileFn: () => "SECRET-MARKER{" }),
    (e) => !e.message.includes("SECRET-MARKER"),
  );
});

test("a failed token exchange names the status, never the assertion", async () => {
  const { privateKey } = keyPair();
  const file = JSON.stringify({ client_email: "sa@x.iam", private_key: privateKey });
  const fetchFn = async () =>
    new Response(JSON.stringify({ error: "invalid_grant", error_description: "bad" }), {
      status: 400,
    });
  await assert.rejects(
    getServiceAccountToken({ saPath: "p", scope: "s", fetchFn, readFileFn: () => file }),
    (e) => /400/.test(e.message) && /invalid_grant/.test(e.message) && !/eyJ/.test(e.message),
  );
});
