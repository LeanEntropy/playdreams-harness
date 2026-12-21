// Secret redaction for text that is about to be PERSISTED (the transcript index today; any
// other durable store tomorrow). A transcript legitimately contains whatever the session
// pasted into it — a key, a bearer header, a `.env` line — and an index is a second copy of
// that text living outside `~/.claude/`, so the redaction happens at WRITE time: a secret that
// never enters the index cannot leak out of a query, a `--json` dump or a grep.
//
// Scope note: the harness already has `block-secret-reads.mjs`, but that one classifies PATHS
// and COMMANDS (is this tool call about to read `.env`?). It has no notion of secret-shaped
// TEXT, so there was nothing to reuse; this is the text-side complement, kept as a shared
// library module rather than private to one script.
//
// Deliberately over-eager: a false positive costs one unsearchable token, a false negative
// costs a leaked credential. Two things bound the over-eagerness, because they are the needles
// this index exists to find: HEX-ONLY runs (git SHAs, sha256 digests) and PATHS/URLs that carry
// no credentials are never redacted, at any length.
//
// The enumerated list used to be the WHOLE rule, which left five ordinary shapes — a JWT, a PEM
// private key, a `postgres://user:pass@host` URL, a `Authorization: Digest …` header and a plain
// opaque base64 token — passing through untouched. The provider patterns are now the fast path,
// and `isOpaqueSecret` is the catch-all behind them.

export const REDACTED = "[REDACTED]";

const b64 = "[A-Za-z0-9+/=_-]";

/**
 * Each rule redacts either capture group 1 (the value part, so `TOKEN=` keeps its name) or the
 * whole match. `label` names what was removed when that is worth knowing (a multi-line PEM block
 * collapsing to one token would otherwise be unreadable).
 */
export const SECRET_RULES = [
  // A PEM private key: whole block, however many lines, one token. FIRST, so the base64 body
  // inside it is never redacted line-by-line into unrecognisable confetti.
  {
    re: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
    label: "[REDACTED:pem]",
  },
  // A JWT: three base64url segments, the first of which starts `eyJ` (a `{"` header).
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, label: "[REDACTED:jwt]" },
  // Credentials in a URL: `scheme://user:pass@host`. Only the `user:pass` goes — the host is
  // exactly the part a later search needs. Covers every connection string with credentials
  // (postgres, mysql, mongodb(+srv), redis, amqp, https, …) in one rule rather than per scheme.
  {
    re: /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/:@]+:[^\s/@]+)@/gi,
    replace: (_whole, scheme) => `${scheme}${REDACTED}@`,
  },
  // Provider-shaped keys, recognisable on their own.
  { re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g },
  { re: /\b[sr]k_live_[A-Za-z0-9]{16,}/g },
  { re: /\bpk_live_[A-Za-z0-9]{16,}/g },
  { re: /\bAKIA[0-9A-Z]{16}\b/g },
  { re: /\bASIA[0-9A-Z]{16}\b/g },
  { re: /\bgh[pousr]_[A-Za-z0-9]{16,}/g },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g },
  { re: /\bglpat-[A-Za-z0-9_-]{16,}/g },
  { re: /\bnpm_[A-Za-z0-9]{30,}/g },
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { re: /\bAIza[0-9A-Za-z_-]{30,}/g },
  { re: /\bya29\.[0-9A-Za-z_-]{20,}/g },
  // A CivCharts API key (cc_ + a hex or mixed suffix; hex-only runs are otherwise exempt).
  { re: /\bcc_[A-Za-z0-9_-]{16,}/g },
  // A Slack incoming webhook: the URL IS the credential, path included.
  { re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_+-]{10,}/g },
  // `Authorization: <any scheme> <token>`. It used to enumerate Bearer and Basic only, so
  // Digest, Token, ApiKey and every custom scheme walked straight through.
  // The whole value after the scheme goes — quotes and parameters included, because a Digest
  // header carries its material in quoted parameters and stopping at the first quote redacts
  // nothing. `[^\S\n]` rather than `\s`: a separator that may cross a newline swallows the next
  // line instead. The lookahead stops the shape detector re-firing on this rule's replacement.
  {
    re: /\bAuthorization[^\S\n]*:[^\S\n]*[A-Za-z][A-Za-z0-9._-]*[^\S\n]+(?!\[REDACTED)([^\n]{8,})/gi,
  },
  // The same two schemes without the header name (a curl line, a code sample).
  { re: /\b(?:Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{16,})/g },
  // A named secret assigned a long opaque value: `api_key: abc…`, `password = "abc…"`.
  {
    re: /\b(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd|key)\b\s*[:=]\s*["']?([A-Za-z0-9_\-.+/=]{32,})/gi,
  },
  // A `.env` line: SCREAMING_SNAKE name, then a value that looks like material rather than a
  // word (long, no spaces). Anchored per line, so ordinary prose containing `=` is untouched.
  { re: /^\s*[A-Z][A-Z0-9_]{2,}\s*=\s*["']?([^\s"']{12,})/gm },
  // A credential carried in a query string: `?token=…`, `&access_token=…`.
  { re: /[?&](?:token|access_token|api_key|apikey|key|secret|signature|sig)=([^\s&"'<>]{8,})/gi },
];

/** Back-compat: the plain regex list callers already iterate to assert "nothing secret-shaped". */
export const SECRET_PATTERNS = SECRET_RULES.map((r) => r.re);

/** What separates one token from the next when looking for opaque credential material. */
const OPAQUE_DELIM = /([\s,;()[\]{}<>"'`|]+)/;
const OPAQUE_TOKEN = new RegExp(`^${b64}{40,}$`);

/**
 * The entropy catch-all: an opaque base64/base64url run with no provider marker on it. This is
 * what a rotated internal token, a session cookie or a raw `openssl rand -base64 32` looks like,
 * and no enumeration will ever cover them.
 *
 * The exclusions are not conservatism, they are the point of the index:
 *   * it judges a WHOLE delimited token, so anything carrying a `:`, a `.` or a backslash — every
 *     path and every URL — is not base64 and never a candidate. Scanning raw RUNS instead used to
 *     find a mixed-case run in the MIDDLE of `res://scenes/…/Piece_Variant2.tscn` and eat it.
 *   * HEX-ONLY tokens are git SHAs and sha256 digests — the single most-searched needle there is.
 *   * a token of short `/`-separated segments is a source path, not a blob.
 * A token also has to mix cases AND carry a digit or base64 punctuation, so a long CamelCase
 * identifier or an all-lowercase path survives.
 */
export function isOpaqueSecret(s) {
  const t = String(s ?? "");
  if (!OPAQUE_TOKEN.test(t)) return false;
  if (/^[0-9a-fA-F]+$/.test(t)) return false;
  if (!/[a-z]/.test(t) || !/[A-Z]/.test(t)) return false;
  if (!/[0-9+/=]/.test(t)) return false;
  return !looksLikePath(t);
}

function looksLikePath(s) {
  if (!s.includes("/")) return false;
  const parts = s.split("/").filter(Boolean);
  return parts.length >= 2 && parts.every((p) => p.length < 20);
}

const opaqueTokens = (text) => text.split(OPAQUE_DELIM);

function redactOpaque(text) {
  return opaqueTokens(text)
    .map((t) => (isOpaqueSecret(t) ? REDACTED : t))
    .join("");
}

/**
 * Replace every secret-shaped run in `text`. Pure; returns the text unchanged when nothing
 * matches, so a caller can cheaply tell whether anything was redacted by comparing identity.
 */
export function redactSecrets(text) {
  let out = String(text ?? "");
  for (const rule of SECRET_RULES) {
    rule.re.lastIndex = 0;
    out = out.replace(rule.re, (whole, ...rest) => {
      if (rule.replace) return rule.replace(whole, ...rest);
      const token = rule.label ?? REDACTED;
      const group = rest[0];
      // `replace` passes the OFFSET as the next argument when the pattern has no capture
      // group, so the test is "is it a string", never "is it defined" — reading the offset as
      // a captured value silently redacted the wrong slice of every group-less match.
      if (typeof group !== "string") return token;
      const at = whole.lastIndexOf(group);
      return whole.slice(0, at) + token;
    });
  }
  return redactOpaque(out);
}

/**
 * True when `text` still carries something secret-shaped. Used by the leak assertions.
 *
 * The replacement tokens are removed FIRST: `access_token=[REDACTED]` still matches "a named
 * credential assigned a value", so without this a correctly redacted string reports as
 * still-secret and real misses hide behind the noise.
 */
export function containsSecretShape(text) {
  const s = String(text ?? "").replace(/\[REDACTED(?::[a-z]+)?\]/g, "");
  if (
    SECRET_PATTERNS.some((re) => {
      re.lastIndex = 0;
      return re.test(s);
    })
  )
    return true;
  return opaqueTokens(s).some(isOpaqueSecret);
}
