// THE REDACTION CORPUS. Two held-out sets, asserted for PRECISION on both sides, because the
// enumerated-pattern list was previously validated against itself: the test planted four shapes
// the module already knew and then checked them with the module's own pattern list, so five
// ordinary credential forms (a JWT, a PEM key, a `postgres://user:pass@host` URL, a Digest
// `Authorization:` header and a plain opaque base64 token) passed straight through unnoticed.
//
// SECRETS must be unrecoverable after redaction. NON-SECRETS must survive VERBATIM — they are
// the needles the transcript index exists to find, and a redaction that eats git SHAs, sha256
// digests or `res://` paths has destroyed the index to protect it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { containsSecretShape, isOpaqueSecret, redactSecrets } from "./redact-secrets.mjs";

// Secret-shaped fixtures are assembled at runtime so the source never holds a full token match
// (GitHub push protection blocks the public export on one). The runtime value is unchanged.
const fake = (...parts) => parts.join("");

/** ≥15 credential shapes. Each is written the way a session actually pastes it. */
const SECRETS = [
  [
    "jwt",
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk", // gitleaks:allow — fabricated fixture
  ],
  [
    "pem private key",
    fake(
      "-----BEGIN RSA PRIVATE ",
      "KEY-----\nMIIEowIBAAKCAQEAx1QmVjb21lIGEg\nc2VjcmV0IGtleSBibG9iIGhlcmU=\n-----END RSA PRIVATE KEY-----",
    ), // gitleaks:allow — fabricated fixture
  ],
  [
    "pem ec key",
    fake(
      "-----BEGIN EC PRIVATE ",
      "KEY-----\nQUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=\n-----END EC PRIVATE KEY-----",
    ), // gitleaks:allow — fabricated fixture
  ],
  [
    "postgres url",
    "postgres://dbuser:hunter2pass@db.internal:5432/app", // gitleaks:allow — fabricated fixture
  ],
  [
    "mysql url",
    "mysql://root:toor1234@127.0.0.1:3306/main", // gitleaks:allow — fabricated fixture
  ],
  [
    "mongodb+srv url",
    "mongodb+srv://svc:S3cretPw@cluster0.mongodb.net/db", // gitleaks:allow — fabricated fixture
  ],
  [
    "redis url",
    "redis://default:abc123XYZ@cache.local:6379", // gitleaks:allow — fabricated fixture
  ],
  [
    "amqp url",
    "amqp://guest:guestpw@rabbit:5672/", // gitleaks:allow — fabricated fixture
  ],
  [
    "https url credentials",
    "https://deploy:tokenvalue99@registry.example.com/v2/", // gitleaks:allow — fabricated fixture
  ],
  [
    "authorization digest",
    'Authorization: Digest username="bob", nonce="abc123def456"', // gitleaks:allow — fabricated fixture
  ],
  [
    "authorization apikey",
    "Authorization: ApiKey ZmFrZS1rZXktdmFsdWUtMTIz", // gitleaks:allow — fabricated fixture
  ],
  [
    "authorization token",
    "Authorization: Token 0123456789abcdefghij", // gitleaks:allow — fabricated fixture
  ],
  [
    "authorization bearer",
    "Authorization: Bearer abcdefghijklmnopqrstuvwxyz", // gitleaks:allow — fabricated fixture
  ],
  [
    "slack webhook",
    fake("https://hooks.slack.com/services/", "T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX"), // gitleaks:allow — fabricated fixture
  ],
  [
    "google api key",
    fake("AIza", "SyD-1234567890abcdefghijklmnopqrstuv"), // gitleaks:allow — fabricated fixture
  ],
  [
    "google oauth token",
    fake("ya29", ".a0AfH6SMBx1234567890abcdefghijkl"), // gitleaks:allow — fabricated fixture
  ],
  [
    "stripe secret key",
    fake("sk_", "live_51H8xAbCdEfGhIjKlMnOpQrSt"), // gitleaks:allow — fabricated fixture
  ],
  [
    "stripe restricted key",
    fake("rk_", "live_51H8xAbCdEfGhIjKlMnOpQrSt"), // gitleaks:allow — fabricated fixture
  ],
  [
    "npm token",
    fake("npm_", "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"), // gitleaks:allow — fabricated fixture
  ],
  [
    "gitlab pat",
    fake("glpat", "-AbCdEfGhIjKlMnOpQrSt"), // gitleaks:allow — fabricated fixture
  ],
  [
    "anthropic key",
    fake("sk-", "ant-api03-QQQQQQQQQQQQQQQQQQQQQQQQQQQQ"), // gitleaks:allow — fabricated fixture
  ],
  [
    "aws access key",
    fake("AKIA", "IOSFODNN7EXAMPLE"), // gitleaks:allow — fabricated fixture
  ],
  [
    "github token",
    fake("ghp_", "TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT"), // gitleaks:allow — fabricated fixture
  ],
  [
    "slack bot token",
    fake("xoxb", "-9911223344-YYzzYYzzYYzz"), // gitleaks:allow — fabricated fixture
  ],
  [
    "opaque base64 token",
    "Kx7ZqPl2mNvB8sTdWyEr4UhJgFa6CvXn9QzLkMoP1RtY3sD5", // gitleaks:allow — fabricated fixture
  ],
  [
    "opaque base64url token",
    "Kx7ZqPl2mNvB8sTdWyEr4UhJgFa6CvXn9QzLkMoP1Rt-3sD5_a", // gitleaks:allow — fabricated fixture
  ],
  [
    "png data uri body",
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", // gitleaks:allow — fabricated fixture
  ],
  [
    "env line",
    "DEPLOY_TOKEN=Zm9vYmFyYmF6cXV4MTIzNA", // gitleaks:allow — fabricated fixture
  ],
  [
    "query string credential",
    "https://api.example.com/v1/run?access_token=aGVsbG93b3JsZDEyMzQ1", // gitleaks:allow — fabricated fixture
  ],
];

/**
 * ≥10 things that MUST survive. A base64 PNG data-URI body is deliberately NOT here: it is long,
 * opaque and mixed-case by construction, it is indistinguishable from a token, and nothing is
 * searchable inside it — so the decision is to redact it and say so (it is in SECRETS above).
 */
const KEEP = [
  ["40-hex git sha", "4f9c1ab2c3d4e5f60718293a4b5c6d7e8f901234"],
  ["64-hex sha256", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
  ["godot resource path", "res://scenes/ui/hud_root.tscn"],
  [
    "long godot resource path",
    "res://scenes/gameplay/board/pieces/AnimatedTilePiece_Variant2.tscn",
  ],
  ["long CamelCase identifier", "ThisIsAVeryLongCamelCaseIdentifierNameUsedInCode"],
  ["uuid", "550e8400-e29b-41d4-a716-446655440000"],
  ["semver", "1.2.3-rc.4"],
  ["windows path", "C:\\projects\\studio\\playdreams\\playdreams-harness\\.playdreams\\scripts"],
  ["deep posix path", "/home/user/projects/some/deep/directory/structure/file.mjs"],
  ["harness command line", "node .playdreams/scripts/transcript-search.mjs --build --limit 10"],
  [
    "https url without credentials",
    "https://github.com/anthropics/claude-code/blob/main/README.md",
  ],
  ["error line", "SCRIPT ERROR: Invalid call. Nonexistent function 'foo' in base 'Node2D'"],
  ["prose with an equals sign", "the budget = 6000 characters, and that is the whole rule"],
];

test("REDACTION precision: every planted secret shape is unrecoverable", () => {
  const missed = [];
  for (const [name, secret] of SECRETS) {
    // Own line, prose above and below: `.env` lines anchor to a line start and an
    // `Authorization:` value runs to a line end, so inline wrapping would test the wrapper.
    const out = redactSecrets(`prose above\n${secret}\nprose below`);
    const gone =
      !out.includes(secret) && out.includes("prose above") && out.includes("prose below");
    if (!gone || containsSecretShape(out)) missed.push(name);
    assert.equal(
      containsSecretShape(secret),
      true,
      `${name}: not even recognised as secret-shaped`,
    );
  }
  console.log(
    `  redaction corpus: ${SECRETS.length - missed.length}/${SECRETS.length} secrets redacted`,
  );
  assert.deepEqual(missed, [], "these secret shapes survived redaction");
});

test("REDACTION precision: every non-secret needle survives verbatim", () => {
  const eaten = [];
  for (const [name, text] of KEEP) {
    if (redactSecrets(text) !== text) eaten.push(`${name} -> ${redactSecrets(text)}`);
    assert.equal(containsSecretShape(text), false, `${name}: falsely flagged as secret-shaped`);
  }
  console.log(`  redaction corpus: ${KEEP.length - eaten.length}/${KEEP.length} non-secrets kept`);
  assert.deepEqual(eaten, [], "these searchable needles were destroyed by redaction");
});

test("REDACTION: a secret inside prose leaves the prose searchable", () => {
  const out = redactSecrets(
    fake("the anthropic key is sk-", "ant-api03-QQQQQQQQQQQQQQQQQQQQQQQQQQQQ for the deploy"),
  );
  assert.match(out, /^the anthropic key is \[REDACTED\] for the deploy$/);
});

test("REDACTION: a URL keeps its host — only the credentials go", () => {
  const out = redactSecrets("postgres://dbuser:hunter2pass@db.internal:5432/app");
  assert.ok(out.includes("db.internal:5432/app"), "the host is what a later search needs");
  assert.ok(!out.includes("hunter2pass"));
});

test("REDACTION: a multi-line PEM block collapses to ONE token", () => {
  const out = redactSecrets(SECRETS.find(([n]) => n === "pem private key")[1]);
  assert.equal(out, "[REDACTED:pem]");
});

test("REDACTION: no-capture-group patterns redact the whole match, not an offset slice", () => {
  // `String.replace` passes the OFFSET as arg 2 when the pattern has no capture group; reading it
  // as a captured value silently redacted the wrong slice of every group-less match.
  assert.equal(redactSecrets(fake("AKIA", "IOSFODNN7EXAMPLE")), "[REDACTED]");
  assert.equal(redactSecrets(fake("x AKIA", "IOSFODNN7EXAMPLE y")), "x [REDACTED] y");
});

test("isOpaqueSecret: hex-only and path-shaped runs are never opaque secrets", () => {
  assert.equal(
    isOpaqueSecret("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    false,
  );
  assert.equal(isOpaqueSecret("scenes/gameplay/board/pieces/tiles/animated/variant2"), false);
  assert.equal(isOpaqueSecret("short"), false);
  assert.equal(isOpaqueSecret("alllowercasenodigitsbutquitelongindeedyesreally"), false);
  assert.equal(isOpaqueSecret("Kx7ZqPl2mNvB8sTdWyEr4UhJgFa6CvXn9QzLkMoP1RtY3sD5"), true);
});

test("a CivCharts key is redacted bare, as an env line and in a Bearer header", () => {
  // Synthetic canaries, not real keys. A hex-only suffix is the shape the opaque rule exempts.
  const hex = `cc_${"0123456789abcdef".repeat(4)}`; // gitleaks:allow — fabricated fixture
  const mixed = "cc_Zx9Lq2Vw7Rt4Yp8Kd3Hs6Nm1"; // gitleaks:allow — fabricated fixture
  for (const key of [hex, mixed])
    for (const text of [
      `key ${key} end`,
      `CIVCHARTS_API_KEY=${key}`,
      `Authorization: Bearer ${key}`,
    ]) {
      assert.equal(containsSecretShape(text), true, text);
      const out = redactSecrets(text);
      assert.equal(out.includes(key.slice(3, 15)), false, out);
      assert.equal(containsSecretShape(out), false, out);
    }
});

test("redactSecrets is idempotent — a second pass changes nothing", () => {
  for (const [, secret] of SECRETS) {
    const once = redactSecrets(`ctx ${secret} ctx`);
    assert.equal(redactSecrets(once), once);
  }
});

test("every key shape with a provider's prefix is known to the scrub and to findings too", async () => {
  const { scrubString } = await import("./outbound-scrub.mjs");
  const { sourceUrlRefusals } = await import("./research-finding.mjs");
  const tail = "0a1b2c3d4e5f6a7b"; // a stand-in, no key
  for (const prefix of ["cc_", "glpat-", "sk_live_", "sk-"]) {
    const key = `${prefix}${tail}`;
    assert.ok(!redactSecrets(`x ${key} y`).includes(tail), prefix);
    assert.ok(!scrubString(`x ${key} y`, {}).includes(tail), prefix);
    assert.ok(sourceUrlRefusals(`https://example.com/${key}`).length > 0, prefix);
  }
  assert.equal(scrubString("cc_compiler_flags_debug", {}), "cc_compiler_flags_debug");
});
