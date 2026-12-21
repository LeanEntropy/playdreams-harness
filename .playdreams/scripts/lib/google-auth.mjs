// Google service-account OAuth, zero deps: sign a JWT with node:crypto and exchange it for an access
// token at TOKEN_URL (the JWT-bearer grant) — the flow google-auth-library runs internally.
//
// The service-account JSON is read at RUNTIME from the PATH an env variable holds (resolved by
// lib/env-layers.mjs in the CLI). No error ever quotes the file's content, the key, the assertion or
// the token: errors name the VARIABLE. A JSON.parse message is never forwarded — it quotes the text.
import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

export const TOKEN_URL = "https://oauth2.googleapis.com/token";

const b64url = (buf) => Buffer.from(buf).toString("base64url");

// `envVar` names the variable that held `path`, so a failure points at config, never at content.
export function loadServiceAccount(
  path,
  { readFileFn = readFileSync, envVar = "the service account variable" } = {},
) {
  let text;
  try {
    text = readFileFn(path, "utf8");
  } catch (e) {
    throw new Error(
      `cannot read the service account file at ${envVar} (${e.code ?? "read error"})`,
    );
  }
  let sa;
  try {
    sa = JSON.parse(text);
  } catch {
    throw new Error(`service account file at ${envVar} is not valid JSON`);
  }
  if (!sa || typeof sa.client_email !== "string" || typeof sa.private_key !== "string")
    throw new Error(`service account file at ${envVar} is missing client_email/private_key`);
  return { client_email: sa.client_email, private_key: sa.private_key, token_uri: sa.token_uri };
}

// RS256 assertion for the JWT-bearer grant: aud = TOKEN_URL, one hour of validity.
export function signJwt({ clientEmail, privateKey, scope, nowSec }) {
  const header = { alg: "RS256", typ: "JWT" };
  const claim = { iss: clientEmail, scope, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claim))}`;
  const sig = createSign("RSA-SHA256").update(input).sign(privateKey);
  return `${input}.${b64url(sig)}`;
}

export async function getServiceAccountToken({
  saPath,
  scope,
  fetchFn = fetch,
  now = Date.now,
  readFileFn,
  envVar,
}) {
  const sa = loadServiceAccount(saPath, { readFileFn, envVar });
  const nowMs = now();
  const assertion = signJwt({
    clientEmail: sa.client_email,
    privateKey: sa.private_key,
    scope,
    nowSec: Math.floor(nowMs / 1000),
  });
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });
  const res = await fetchFn(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* a non-JSON body: reported by status only */
  }
  if (!res.ok) {
    // { error, error_description } is Google's own diagnosis — it never carries the assertion.
    const detail = [json.error, json.error_description].filter(Boolean).join(": ");
    throw new Error(`OAuth token exchange failed (${res.status})${detail ? `: ${detail}` : ""}`);
  }
  if (typeof json.access_token !== "string") throw new Error("token endpoint returned no token");
  const ttl = Number(json.expires_in) > 0 ? Number(json.expires_in) : 3600;
  return { accessToken: json.access_token, expiresAt: nowMs + ttl * 1000 };
}
