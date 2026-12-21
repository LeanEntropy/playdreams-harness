import assert from "node:assert/strict";
import { test } from "node:test";
import { TOKEN_URL } from "./google-auth.mjs";
import { OAuthGrantError, refreshAccessToken } from "./google-oauth-user.mjs";

const creds = { clientId: "cid-1", clientSecret: "cs-1", refreshToken: "rt-SECRET-MARKER" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status });

test("refreshAccessToken posts a refresh_token grant", async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return json({ access_token: "at-1", expires_in: 3600 });
  };
  const res = await refreshAccessToken({ ...creds, fetchFn, now: () => 1000 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, TOKEN_URL);
  assert.equal(calls[0].init.method, "POST");
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get("grant_type"), "refresh_token");
  assert.equal(body.get("client_id"), "cid-1");
  assert.equal(body.get("refresh_token"), "rt-SECRET-MARKER");
  assert.equal(res.accessToken, "at-1");
  assert.equal(res.expiresAt, 1000 + 3600 * 1000);
});

test("invalid_grant raises OAuthGrantError naming the variable, not the value", async () => {
  const fetchFn = async () =>
    json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400);
  await assert.rejects(
    () => refreshAccessToken({ ...creds, fetchFn }),
    (e) => {
      assert.ok(e instanceof OAuthGrantError);
      assert.match(e.message, /ADMOB_REFRESH_TOKEN/);
      assert.match(e.message, /7 days/);
      assert.ok(!e.message.includes("rt-SECRET-MARKER"));
      assert.ok(!e.message.includes("cs-1"));
      return true;
    },
  );
});

test("another token error is a plain Error that still hides the credentials", async () => {
  const fetchFn = async () => json({ error: "invalid_client" }, 401);
  await assert.rejects(
    () => refreshAccessToken({ ...creds, fetchFn }),
    (e) => {
      assert.ok(!(e instanceof OAuthGrantError));
      assert.match(e.message, /401/);
      assert.ok(!e.message.includes("rt-SECRET-MARKER") && !e.message.includes("cs-1"));
      return true;
    },
  );
});
