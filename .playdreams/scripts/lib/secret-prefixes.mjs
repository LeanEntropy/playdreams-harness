// The one list of key shapes a provider marks with a prefix. redact-secrets.mjs (local stores),
// outbound-scrub.mjs (what leaves the machine) and research-finding.mjs (shared claims) all read it, so a
// new provider is known everywhere at once. Pure text: the telemetry worker loads it too.

// CivCharts. With a digit, so a name such as cc_compiler_flags_debug is none.
export const CIVCHARTS_SHAPE = "cc_(?=[A-Za-z0-9_-]*\\d)[A-Za-z0-9_-]{16,}";
export const KEY_SHAPES = Object.freeze([
  "sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}",
  "[sr]k_live_[A-Za-z0-9]{16,}",
  "pk_live_[A-Za-z0-9]{16,}",
  "A[KS]IA[0-9A-Z]{16}\\b",
  "gh[pousr]_[A-Za-z0-9]{16,}",
  "github_pat_[A-Za-z0-9_]{20,}",
  "glpat-[A-Za-z0-9_-]{16,}",
  "npm_[A-Za-z0-9]{30,}",
  "xox[abprs]-[A-Za-z0-9-]{10,}",
  "AIza[0-9A-Za-z_-]{30,}",
  "ya29\\.[0-9A-Za-z_-]{20,}",
  CIVCHARTS_SHAPE,
]);
/** All of them in one group, for a larger pattern. */
export const ANY_KEY = `(?:${KEY_SHAPES.join("|")})`;
