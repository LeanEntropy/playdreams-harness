// Google OAuth for a USER-consented credential (the AdMob API has no service-account access): trade a
// long-lived refresh token for a short-lived access token at TOKEN_URL (grant_type=refresh_token).
// The one-time consent that mints the refresh token is an owner action (_env-config.md); this module
// only refreshes. No error ever quotes the client secret, the refresh token or the access token —
// errors name the VARIABLE.
//
// Docs: https://developers.google.com/identity/protocols/oauth2#expiration — a refresh token minted
// while the OAuth consent screen is in "Testing" mode expires after 7 days; an expired or revoked
// token comes back as HTTP 400 { "error": "invalid_grant" }.
import { TOKEN_URL } from "./google-auth.mjs";

export class OAuthGrantError extends Error {
  constructor(message) {
    super(message);
    this.name = "OAuthGrantError";
  }
}

export async function refreshAccessToken({
  clientId,
  clientSecret,
  refreshToken,
  fetchFn = fetch,
  now = Date.now,
  envVar = "ADMOB_REFRESH_TOKEN",
}) {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
  });
  const res = await fetchFn(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const nowMs = now();
  let json = {};
  try {
    json = JSON.parse(await res.text());
  } catch {
    /* a non-JSON body: reported by status only */
  }
  if (!res.ok) {
    if (json.error === "invalid_grant")
      throw new OAuthGrantError(
        `${envVar} was refused (invalid_grant): the refresh token is expired or revoked. While the ` +
          "OAuth consent screen is in Testing mode Google expires refresh tokens after 7 days — " +
          "publish the consent screen, re-run the one-time consent and replace the token (_env-config.md).",
      );
    // Only Google's error CODE is forwarded: it never carries the secret or the token.
    const code = typeof json.error === "string" ? `: ${json.error.slice(0, 60)}` : "";
    throw new Error(`OAuth refresh for ${envVar} failed (HTTP ${res.status})${code}`);
  }
  if (typeof json.access_token !== "string") throw new Error("token endpoint returned no token");
  const ttl = Number(json.expires_in) > 0 ? Number(json.expires_in) : 3600;
  return { accessToken: json.access_token, expiresAt: nowMs + ttl * 1000 };
}
