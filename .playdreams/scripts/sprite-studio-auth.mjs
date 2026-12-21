// The security boundary for the Sprite Studio HTTP surface. Defence in depth BEHIND the router
// exclusion (which is the actual boundary). Binding to 127.0.0.1 proves nothing on its own:
// companion-router proxies the public hostname into this process, so a tunnelled request arrives
// with a loopback peer address.
//
// The realistic attacker is a page in the user's own browser, so three controls stack:
//   - a per-process session token no other origin can read (handed over in a URL fragment, which
//     the browser never sends to the server, so it cannot land in an access log),
//   - an exact Host match, which is what defeats DNS rebinding (an Origin check alone does not:
//     a rebound hostile page's Origin is its own, but so is a legitimately-navigated one's Host),
//   - an exact Origin plus a content type no cross-site form can produce, which is the CSRF half.
//
// Every check FAILS CLOSED: an unanticipated shape (absent header, array-valued header, unknown
// method, unusable port) is a rejection, never a pass, and no request shape throws.
//
// TWO CONSTRAINTS THIS MODULE CANNOT ENFORCE, which its callers must keep:
//
//   1. The token is read from the HEADER ONLY, and that is load-bearing. A custom header forces a
//      preflight, which is what makes the safe-method path (the one that skips Origin) unreachable
//      cross-origin. Adding a `?t=` query fallback so an `<img src>` can fetch private media would
//      let a cross-origin GET from any page reach `ok: true`. Do not add one.
//   2. The shell's bootstrap GET is a top-level navigation carrying the token in a fragment, so it
//      arrives with NO token header and is refused BAD_TOKEN. A downstream route must therefore be
//      exempt from this gate, and that exemption is exactly where an over-broad carve-out becomes
//      the bypass. The exempt route serves the shell document only: it holds no secret, reads no
//      user data, and is not a mutation sink.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { fsyncDir } from "./sprite-studio-fs.mjs";
import { assertStoreIgnored, paths } from "./sprite-studio-paths.mjs";

export const TOKEN_HEADER = "x-sprite-studio-token";
export const SECURITY_HEADERS = {
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

const JSON_TYPE = "application/json";
const TOKEN_BYTES = 32; // 256 bits
const TOKEN_MODE = 0o600;
// Everything NOT on this list — including an absent or unrecognised method — takes the full
// mutation path. Listing the mutating verbs instead would wave through the ones nobody thought of.
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Write the token with mode 0600 from the instant it exists.
 *
 * `writeFileAtomic` cannot be used here: it stages through `openSync(path, "w")`, which creates
 * the staged file at 0666 & ~umask and would leave a world-readable copy of the secret in tmp/
 * for the length of the write. chmod-after-write closes the window on the destination but not on
 * the staged file. Staging with an explicit mode and renaming keeps both the atomicity and the
 * mode — and because rename replaces the destination inode, a pre-existing 0666 token file is
 * replaced by this 0600 one rather than keeping its old mode.
 */
function writeSecretAtomic(dest, data, tmpDir) {
  mkdirSync(tmpDir, { recursive: true });
  mkdirSync(dirname(dest), { recursive: true });
  const staged = join(tmpDir, `${randomUUID()}.token.part`);
  // "wx" so the mode is never skipped by landing on an existing file, and a unique name so it
  // cannot collide. On Windows the mode argument is ignored; the store tree is gitignored and
  // user-scoped there.
  const fd = openSync(staged, "wx", TOKEN_MODE);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(staged, dest);
  } catch (e) {
    rmSync(staged, { force: true });
    throw e;
  }
  fsyncDir(dirname(dest));
  return dest;
}

/**
 * A fresh 256-bit session token, persisted at mode 0600. Called once per server process, so every
 * process gets a new secret and a stale token from a previous run is worthless. The value is
 * returned to the caller and NEVER logged, thrown, or echoed in an error.
 *
 * The gitignore gate runs HERE rather than being inherited from whoever created the store, because
 * `writeSecretAtomic` creates the store directory if it is missing. Without this, a first call on a
 * tree with no store yet would create one and drop a secret into it having never passed the gate —
 * making "the secret cannot be committed" a property of call order instead of of the write.
 * `deps` is forwarded so a test can inject `exec`, the same shape `initStore` takes.
 */
export function ensureSessionToken(root, deps = {}) {
  const { rand = randomBytes } = deps;
  assertStoreIgnored(root, deps);
  const bytes = rand(TOKEN_BYTES);
  if (!Buffer.isBuffer(bytes) || bytes.length !== TOKEN_BYTES)
    throw new Error(`session token source returned ${bytes?.length ?? "?"} bytes, expected 32`);
  const token = Buffer.from(bytes).toString("hex");
  const p = paths(root);
  writeSecretAtomic(p.sessionToken, `${token}\n`, p.tmp);
  return token;
}

export const expectedOrigins = (port) => [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
/**
 * The hand-off URL. The token rides in the FRAGMENT, which the browser never sends to the server,
 * so it cannot land in an access log — but that is the only place the fragment protects it.
 *
 * CALLER CONSTRAINT: this URL must be printed ONCE, for the user, and never written to a file or a
 * structured log. It still reaches terminal scrollback, agent transcripts, browser history and the
 * session-restore store, and none of those are cleared when the process that minted the token
 * exits. Treat the whole string as the secret it contains.
 */
export const oneShotUrl = (port, token) => `http://127.0.0.1:${port}/art-studio#t=${token}`;

const deny = (status, code, error) => ({ ok: false, status, code, error });

/**
 * Constant-time secret comparison that also tolerates unequal lengths.
 *
 * Exported ONLY so the suite can pin the control itself. Timing is not unit-testable, but the
 * presence of the control is decidable, and every token shape a test can supply denies under a
 * naive `!==` too — so without a structural test a "simplify this" pass could delete constant-time
 * comparison and leave the suite green. See the test named for this function.
 *
 * `timingSafeEqual` throws on differing buffer lengths, and returning early on a length mismatch
 * would leak the token's length through timing. Hashing both sides first makes every comparison a
 * fixed 32-byte one regardless of what the caller supplied, so neither length nor content leaks.
 */
export function secretsMatch(supplied, expected) {
  if (typeof supplied !== "string" || typeof expected !== "string") return false;
  if (supplied.length === 0 || expected.length === 0) return false;
  const digest = (s) => createHash("sha256").update(s, "utf8").digest();
  return timingSafeEqual(digest(supplied), digest(expected));
}

/** A header value is only usable when it arrived exactly once, as a string. */
const headerString = (value) => (typeof value === "string" ? value : null);

function normalizePort(port) {
  const n = typeof port === "string" && port.trim() !== "" ? Number(port) : port;
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

/**
 * The one gate every request passes. Returns `{ ok: true }` or a rejection carrying the status,
 * a stable machine code and a human error that never contains the token or any other secret.
 */
export function checkRequest(req, options) {
  // The `= {}` parameter default fires only on `undefined`, so `checkRequest(req, null)` would
  // throw on destructuring; and an `allowContentTypes` element with a throwing `toString` escapes
  // `String(t)`. Neither is attacker-reachable — both are server-authored — but this module's
  // contract is that a crash INSIDE the security check is worse than a rejection, so "never
  // throws" holds without qualification. The message stays static: it must never carry a value.
  try {
    return evaluate(req, options ?? {});
  } catch {
    return deny(500, "BAD_CONFIG", "the security check could not evaluate its own configuration");
  }
}

function evaluate(req, { port, token, allowContentTypes = [JSON_TYPE] }) {
  const resolvedPort = normalizePort(port);
  if (resolvedPort === null)
    return deny(500, "BAD_CONFIG", "the server was started without a usable port");
  if (!Array.isArray(allowContentTypes))
    return deny(500, "BAD_CONFIG", "allowContentTypes must be an array of media types");

  const h = req?.headers ?? {};

  // Token first: it is the only check that distinguishes the app shell from any other caller, and
  // a non-holder learns nothing about Origin or Host policy from the response.
  if (!secretsMatch(headerString(h[TOKEN_HEADER]), typeof token === "string" ? token : ""))
    return deny(403, "BAD_TOKEN", "missing or incorrect X-Sprite-Studio-Token");

  // Host, exactly — this is the DNS-rebinding defence. A hostile name that resolves to 127.0.0.1
  // still arrives with its own Host header.
  const origins = expectedOrigins(resolvedPort);
  const hosts = origins.map((o) => o.slice("http://".length));
  const host = headerString(h.host);
  if (host === null || !hosts.includes(host))
    return deny(403, "BAD_HOST", `Host must be exactly ${hosts.join(" or ")}`);

  const method = headerString(req?.method)?.toUpperCase() ?? "";
  if (SAFE_METHODS.has(method)) return { ok: true };

  const origin = headerString(h.origin);
  if (origin === null || origin === "")
    return deny(
      403,
      "BAD_ORIGIN",
      "a mutation with no Origin header is refused: a browser always sends one on a cross-origin write, so its absence means the caller is not the app shell",
    );
  if (!origins.includes(origin))
    return deny(403, "BAD_ORIGIN", `Origin must be exactly ${origins.join(" or ")}`);

  // The CSRF half: a cross-site <form> can only ever send these three types, so refusing
  // everything outside the endpoint's allow-list means a form post can never reach a handler.
  const allowed = allowContentTypes.map((t) => String(t).toLowerCase());
  const ct = (headerString(h["content-type"]) ?? "").split(";")[0].trim().toLowerCase();
  if (!allowed.includes(ct))
    return deny(415, "BAD_CONTENT_TYPE", `Content-Type must be ${allowed.join(" or ")}`);

  return { ok: true };
}
