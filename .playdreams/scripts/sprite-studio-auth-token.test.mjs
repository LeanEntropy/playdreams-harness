import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  ensureSessionToken,
  expectedOrigins,
  SECURITY_HEADERS,
  secretsMatch,
} from "./sprite-studio-auth.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";

// The secret half of the boundary: minting the session token, writing it safely, and pinning the
// constant-time comparison. The request gate itself lives in sprite-studio-auth.test.mjs.
const PORT = 4178;
// A temp store is not inside a git work tree, so the real `git check-ignore` would refuse it.
// Same injection shape `initStore`'s tests use.
const IGNORED = { exec: () => ({ status: 0 }) };

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  return root;
}

test("the token is 256 bits of hex, mode 0600, and regenerated per call", () => {
  const root = store("ss-auth-token-");
  const a = ensureSessionToken(root, IGNORED);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(readFileSync(paths(root).sessionToken, "utf8").trim(), a);
  if (process.platform !== "win32")
    assert.equal(statSync(paths(root).sessionToken).mode & 0o777, 0o600);
  assert.notEqual(ensureSessionToken(root, IGNORED), a, "a new process gets a new token");
});

test("the token comes from a CSPRNG, 32 bytes at a time, and leaves no staged copy behind", () => {
  const root = store("ss-auth-csprng-");
  const sizes = [];
  const token = ensureSessionToken(root, {
    ...IGNORED,
    rand: (n) => {
      sizes.push(n);
      return Buffer.alloc(n, 0xab);
    },
  });
  assert.deepEqual(sizes, [32], "exactly one 32-byte (256-bit) draw");
  assert.equal(token, "ab".repeat(32));
  assert.deepEqual(readdirSync(paths(root).tmp), [], "no world-readable staged copy is left");
});

test("the token is staged in the secret folder when there is one, else in tmp as before", () => {
  const root = store("ss-auth-staged-");
  const secret = makeTempDir("ss-auth-secret-");
  const asked = [];
  const secretDir = (tmp) => {
    asked.push(tmp);
    return asked.length === 1 ? secret : null; // null: Mac, Linux, or it could not be closed
  };
  for (let i = 0; i < 2; i++) {
    const token = ensureSessionToken(root, { ...IGNORED, secretDir });
    assert.equal(readFileSync(paths(root).sessionToken, "utf8").trim(), token);
  }
  assert.deepEqual(asked, [paths(root).tmp, paths(root).tmp]);
  assert.deepEqual([readdirSync(secret), readdirSync(paths(root).tmp)], [[], []]);
});

test("both loopback origins are accepted", () => {
  assert.deepEqual(expectedOrigins(PORT), [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
  assert.deepEqual(SECURITY_HEADERS, {
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
});

test("a store that is not gitignored refuses to receive the secret", () => {
  const root = store("ss-auth-ignore-");
  assert.throws(
    () => ensureSessionToken(root, { exec: () => ({ status: 1 }) }),
    /STORE_NOT_IGNORED|not gitignored/,
  );
  assert.equal(existsSync(paths(root).sessionToken), false, "no secret was written");
});

// WHAT THIS PINS, AND WHAT IT DOES NOT.
//
// Caught: deleting `timingSafeEqual`; digesting only one side; comparing the two secrets directly;
// and ANY early return added ahead of the constant-time compare, in any spelling -- strict `!==`,
// loose `!=`, a subtraction, `Buffer.byteLength`, or an aliased `===` fast path. The return-count
// assertion is what makes the spelling irrelevant: a leak that exits early must add a `return`.
//
// NOT caught: a comparison folded into the final return expression through aliases, e.g.
// `const a = supplied; return a === b || timingSafeEqual(...)`. That keeps the count at three and
// names neither secret, so no check over source text reaches it. It is a deliberate act rather
// than a refactor slip, and closing it would need an AST. Stated limit, not an ignored gap.
//
// The length-compare pattern below is NOT redundant with the count: an in-expression leak such as
// `return supplied.length === expected.length && timingSafeEqual(...)` also keeps three returns,
// and the pattern is what catches it. Neither assertion subsumes the other; keep both.
// Timing is not unit-testable, but the PRESENCE of the control is decidable — and it has to be
// pinned in code, because every token shape a test can supply denies under a naive `!==` too.
// Reverting `secretsMatch` to `supplied !== expected` must turn this test RED.
test("the token comparison is constant-time by construction, not by convention", () => {
  const src = readFileSync(new URL("./sprite-studio-auth.mjs", import.meta.url), "utf8");
  const body = /export function secretsMatch[\s\S]*?^\}/m.exec(src)?.[0];
  assert.ok(body, "secretsMatch must be exported so this control can be pinned");

  assert.match(body, /timingSafeEqual\(/, "the comparison must go through crypto.timingSafeEqual");
  assert.match(body, /createHash\("sha256"\)/, "both sides must be digested to a fixed length");
  assert.match(body, /digest\(supplied\)/, "the supplied value must be digested, not compared raw");
  assert.match(body, /digest\(expected\)/, "the expected value must be digested, not compared raw");
  // The type guards legitimately use `!==` against "string"; what must never appear is the two
  // secrets compared against each other, which is exactly the revert this test exists to catch.
  assert.doesNotMatch(
    body,
    /supplied\s*[!=]==\s*expected|expected\s*[!=]==\s*supplied/,
    "the two secrets must never be compared with === or !==",
  );
  // An early length return is THE canonical timing leak on a secret compare, and it is what the
  // digest exists to close. It runs BEFORE timingSafeEqual, so pinning that call alone would let
  // the leak back in with the test still green. The zero-length guard above compares against a
  // literal, not against the other secret, so it does not trip this.
  assert.doesNotMatch(
    body,
    /(supplied|expected)\.length\s*[!=]==\s*(supplied|expected)\.length/,
    "the two secrets' lengths must never be compared: that is the leak the digest exists to close",
  );
  // Spelling-independent: every early exit ahead of the digest costs a `return`, whatever words it
  // is written in. If a legitimate restructure changes this count (merging the two guards, say),
  // confirm no early exit was ADDED and then update the number -- do not delete the assertion.
  assert.equal(
    (body.match(/\breturn\b/g) || []).length,
    3,
    "secretsMatch has exactly three returns - two type/emptiness guards and the timingSafeEqual result; any fourth is an early exit running before the constant-time compare",
  );
});

test("secretsMatch itself accepts only an exact match, whatever the shape", () => {
  const s = "a".repeat(64);
  assert.equal(secretsMatch(s, s), true);
  for (const [a, b] of [
    [s, `${s}x`],
    [`${s}x`, s],
    [s.slice(0, 63), s],
    ["", ""],
    [s, ""],
    [null, s],
    [s, undefined],
    [["a"], "a"],
  ])
    assert.equal(secretsMatch(a, b), false, `${String(a)} vs ${String(b)}`);
});
