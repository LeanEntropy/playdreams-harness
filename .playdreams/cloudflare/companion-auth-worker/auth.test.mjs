// .playdreams/cloudflare/companion-auth-worker/auth.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBasicAuth, constantTimeEqual, subdomainOf, isAuthorized } from "./src/auth.mjs";

const enc = (u, p) => "Basic " + Buffer.from(`${u}:${p}`).toString("base64");

test("parseBasicAuth decodes user:pass and rejects junk", () => {
  assert.deepEqual(parseBasicAuth(enc("director", "s3cret")), { user: "director", pass: "s3cret" });
  assert.equal(parseBasicAuth(null), null);
  assert.equal(parseBasicAuth("Bearer xyz"), null);
  assert.deepEqual(parseBasicAuth(enc("a", "b:c")), { user: "a", pass: "b:c" }); // pass may contain ':'
});

test("constantTimeEqual is value-correct", () => {
  assert.equal(constantTimeEqual("abc", "abc"), true);
  assert.equal(constantTimeEqual("abc", "abd"), false);
  assert.equal(constantTimeEqual("abc", "abcd"), false);
});

test("subdomainOf extracts <project> from a flat -companion host", () => {
  assert.equal(subdomainOf("maj-companion.games.example", "games.example"), "maj");
  assert.equal(subdomainOf("maj-companion.games.example"), null); // no default base: unset is off
  assert.equal(subdomainOf("games.example", "games.example"), null);
  assert.equal(subdomainOf("maj.games.example", "games.example"), null); // not a -companion host
});

test("isAuthorized accepts the right creds only", () => {
  assert.equal(isAuthorized(enc("director", "pw"), "director", "pw"), true);
  assert.equal(isAuthorized(enc("director", "nope"), "director", "pw"), false);
  assert.equal(isAuthorized(null, "director", "pw"), false);
});
