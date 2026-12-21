import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRequest, TOKEN_HEADER } from "./sprite-studio-auth.mjs";

// Every rejection path through `checkRequest`. The session token itself — minting, file mode, and
// the constant-time comparison — is covered by sprite-studio-auth-token.test.mjs.
const PORT = 4178;
const TOKEN = "t".repeat(64);
// `...over` must come BEFORE `headers`: spread after it, an `over.headers` override REPLACES the
// merged header set instead of extending it, and every "one bad header" case silently degrades
// into a no-token request that fails for the wrong reason.
const good = (over = {}) => ({
  method: "POST",
  ...over,
  headers: {
    host: `127.0.0.1:${PORT}`,
    origin: `http://127.0.0.1:${PORT}`,
    "content-type": "application/json",
    [TOKEN_HEADER]: TOKEN,
    ...over.headers,
  },
});

test("a well-formed request with the token passes", () => {
  assert.deepEqual(checkRequest(good(), { port: PORT, token: TOKEN }), { ok: true });
});

test("a missing or wrong token is 403 whatever else is right", () => {
  const noToken = good();
  delete noToken.headers[TOKEN_HEADER];
  assert.equal(checkRequest(noToken, { port: PORT, token: TOKEN }).status, 403);
  assert.equal(
    checkRequest(good({ headers: { [TOKEN_HEADER]: "x".repeat(64) } }), {
      port: PORT,
      token: TOKEN,
    }).code,
    "BAD_TOKEN",
  );
});

test("token comparison tolerates any shape without leaking length", () => {
  for (const supplied of [
    TOKEN.slice(0, 63), // right prefix, one char short
    `${TOKEN}extra`, // right prefix, longer
    "", // empty
    [TOKEN], // header arrays are not strings
    undefined,
    null,
    0,
  ]) {
    const r = checkRequest(good({ headers: { [TOKEN_HEADER]: supplied } }), {
      port: PORT,
      token: TOKEN,
    });
    assert.equal(r.ok, false, String(supplied));
    assert.equal(r.code, "BAD_TOKEN", String(supplied));
    assert.equal(r.status, 403, String(supplied));
  }
});

test("a server with no usable token configured refuses everything", () => {
  for (const token of ["", undefined, null, 12345]) {
    const r = checkRequest(good({ headers: { [TOKEN_HEADER]: TOKEN } }), { port: PORT, token });
    assert.equal(r.ok, false, String(token));
    assert.equal(r.code, "BAD_TOKEN", String(token));
  }
});

test("a foreign Origin, a foreign Host, and a MISSING Origin on a mutation are all refused", () => {
  assert.equal(
    checkRequest(good({ headers: { origin: "https://evil.example" } }), {
      port: PORT,
      token: TOKEN,
    }).code,
    "BAD_ORIGIN",
  );
  assert.equal(
    checkRequest(good({ headers: { host: "goblin-companion.games.example" } }), {
      port: PORT,
      token: TOKEN,
    }).code,
    "BAD_HOST",
  );
  const noOrigin = good();
  delete noOrigin.headers.origin;
  const r = checkRequest(noOrigin, { port: PORT, token: TOKEN });
  assert.equal(r.ok, false);
  assert.equal(r.code, "BAD_ORIGIN");
  assert.match(r.error, /browser always sends one/i);
});

test("the DNS-rebinding shapes of Host are refused", () => {
  for (const host of [
    "127.0.0.1.evil.example:4178", // suffix attack
    "evil.example", // no port at all
    `127.0.0.1:${PORT + 1}`, // right host, wrong port
    "127.0.0.1", // right host, no port
    "", // present but empty
    undefined, // absent
    [`127.0.0.1:${PORT}`], // header array
  ]) {
    const r = checkRequest(good({ headers: { host } }), { port: PORT, token: TOKEN });
    assert.equal(r.ok, false, String(host));
    assert.equal(r.code, "BAD_HOST", String(host));
    assert.equal(r.status, 403, String(host));
  }
});

test("Origin must match exactly — no scheme, port or subdomain slack", () => {
  for (const origin of [
    "https://127.0.0.1:4178", // https, not http
    "http://127.0.0.1:4179", // wrong port
    "http://evil.localhost:4178", // subdomain
    "null", // sandboxed iframe / data: document
    `http://127.0.0.1:${PORT}/`, // trailing slash is not an origin
    "", // present but empty
  ]) {
    const r = checkRequest(good({ headers: { origin } }), { port: PORT, token: TOKEN });
    assert.equal(r.ok, false, String(origin));
    assert.equal(r.code, "BAD_ORIGIN", String(origin));
  }
});

test("a GET needs the token and the Host, but no Origin", () => {
  const g = { method: "GET", headers: { host: `localhost:${PORT}`, [TOKEN_HEADER]: TOKEN } };
  assert.deepEqual(checkRequest(g, { port: PORT, token: TOKEN }), { ok: true });
});

test("an absent or unrecognised method is treated as a mutation, not waved through", () => {
  for (const method of [undefined, "", "TRACE", "CONNECT", "FROB"]) {
    const r = checkRequest(
      { method, headers: { host: `127.0.0.1:${PORT}`, [TOKEN_HEADER]: TOKEN } },
      {
        port: PORT,
        token: TOKEN,
      },
    );
    assert.equal(r.ok, false, String(method));
    assert.equal(r.code, "BAD_ORIGIN", String(method));
  }
});

test("a lower-case method name still gets the mutation checks", () => {
  const r = checkRequest(good({ method: "post", headers: { "content-type": "text/plain" } }), {
    port: PORT,
    token: TOKEN,
  });
  assert.equal(r.code, "BAD_CONTENT_TYPE");
});

test("a request with no headers at all is refused, not crashed on", () => {
  const r = checkRequest({ method: "GET" }, { port: PORT, token: TOKEN });
  assert.equal(r.ok, false);
  assert.equal(r.code, "BAD_TOKEN");
});

test("form content types a cross-site page CAN produce are refused outright", () => {
  for (const ct of [
    "application/x-www-form-urlencoded",
    "multipart/form-data; boundary=x",
    "text/plain",
  ]) {
    const r = checkRequest(good({ headers: { "content-type": ct } }), { port: PORT, token: TOKEN });
    assert.equal(r.code, "BAD_CONTENT_TYPE", ct);
    assert.equal(r.status, 415, ct);
  }
});

test("a missing content type on a mutation is refused", () => {
  const noCt = good();
  delete noCt.headers["content-type"];
  const r = checkRequest(noCt, { port: PORT, token: TOKEN });
  assert.equal(r.code, "BAD_CONTENT_TYPE");
  assert.equal(r.status, 415);
});

test("the content type is matched on the media type alone, case-insensitively", () => {
  assert.deepEqual(
    checkRequest(good({ headers: { "content-type": "Application/JSON; charset=utf-8" } }), {
      port: PORT,
      token: TOKEN,
    }),
    { ok: true },
  );
});

test("the upload endpoint may allow its explicit image types instead", () => {
  const r = checkRequest(good({ headers: { "content-type": "image/png" } }), {
    port: PORT,
    token: TOKEN,
    allowContentTypes: ["image/png", "image/jpeg"],
  });
  assert.deepEqual(r, { ok: true });
  assert.equal(
    checkRequest(good({ headers: { "content-type": "image/gif" } }), {
      port: PORT,
      token: TOKEN,
      allowContentTypes: ["image/png", "image/jpeg"],
    }).code,
    "BAD_CONTENT_TYPE",
  );
});

test("an unusable port configuration refuses rather than inventing an origin", () => {
  for (const port of [undefined, null, "", 0, -1, 70000, 1.5, "abc"]) {
    const r = checkRequest(good(), { port, token: TOKEN });
    assert.equal(r.ok, false, String(port));
    assert.equal(r.code, "BAD_CONFIG", String(port));
    assert.equal(r.status, 500, String(port));
  }
  assert.deepEqual(checkRequest(good({ headers: {} }), { port: String(PORT), token: TOKEN }), {
    ok: true,
  });
});

test("a malformed allowContentTypes refuses instead of crashing the handler", () => {
  for (const allowContentTypes of ["application/json", null, 7]) {
    const r = checkRequest(good(), { port: PORT, token: TOKEN, allowContentTypes });
    assert.equal(r.ok, false, String(allowContentTypes));
    assert.equal(r.code, "BAD_CONFIG", String(allowContentTypes));
    assert.equal(r.status, 500, String(allowContentTypes));
  }
  const r = checkRequest(good(), { port: PORT, token: TOKEN, allowContentTypes: [] });
  assert.equal(r.code, "BAD_CONTENT_TYPE", "an empty allow-list allows nothing");
});

test("no rejection ever echoes the token back", () => {
  const secret = "s3cr3t".repeat(10);
  const reqs = [
    good({ headers: { [TOKEN_HEADER]: `${secret}-wrong` } }),
    good({ headers: { origin: "https://evil.example" } }),
    good({ headers: { host: "evil.example" } }),
    good({ headers: { "content-type": "text/plain" } }),
  ];
  for (const req of reqs) {
    const r = checkRequest(req, { port: PORT, token: secret });
    const blob = JSON.stringify(r);
    assert.ok(!blob.includes(secret), `leaked the token: ${blob}`);
    assert.ok(!blob.includes(TOKEN), `leaked the token: ${blob}`);
  }
});

test("no argument shape makes checkRequest throw", () => {
  // `checkRequest(req, null)` would throw on destructuring; a throwing `toString` in the
  // allow-list would escape `String(t)`. Both must come back as a refusal.
  for (const options of [null, undefined]) {
    const r = checkRequest(good(), options);
    assert.equal(r.ok, false, String(options));
    assert.equal(r.code, "BAD_CONFIG", String(options));
    assert.equal(r.status, 500, String(options));
  }
  const hostile = {
    toString() {
      throw new Error("boom");
    },
  };
  const r = checkRequest(good(), { port: PORT, token: TOKEN, allowContentTypes: [hostile] });
  assert.equal(r.ok, false);
  assert.equal(r.code, "BAD_CONFIG");
  assert.equal(r.status, 500);
  assert.ok(!JSON.stringify(r).includes("boom"), "the thrown message must not reach the caller");
});
