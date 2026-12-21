// Per-record anonymization of synced telemetry rows (telemetry-sync.mjs). Structural, not a
// leak scanner: free-text keys are dropped and filesystem paths are cut to a basename. The
// whole-batch scrub (outbound-scrub.mjs) runs after this as the backstop.
//
// A token is a PATH only when it starts with a drive letter (`C:\`, `C:/`), `/`, `./` or `../`,
// or contains a backslash. A slash-separated id that starts with a letter is NOT a path, so model
// ids such as `blackforestlabs/flux-3/image-edit` or `flux-2/dev/text-to-image` survive unchanged
// (the old "two slashes anywhere" rule cut them to `image-edit`, which made FLUX.2 and FLUX.3 rows
// indistinguishable centrally). `model` and `provider` values are never rewritten at all.

const DROP_KEYS = new Set(["comment", "notes"]); // human free-text — never leaves the machine
const EXEMPT_KEYS = new Set(["model", "provider"]);
// NB: the mcp search-capture fields (`query`, `resultCount`, `hit`, `matched`) are the POINT of
// the capture, so they are deliberately NOT dropped; they still pass through path-basenaming.

// A path token: preceded by start, whitespace, a quote, `(`, `=` or `,` (never `:`, so the `//`
// of a URL scheme is not read as a path), then a path start; or any token containing `\`.
const PATH_TOKEN = /(^|[\s"'(=,])((?:[A-Za-z]:[\\/]|\.{0,2}\/)[^\s"',)]*|[^\s"',()]*\\[^\s"',)]*)/g;

export const baseOf = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() ?? p;

export const stripPaths = (s) => s.replace(PATH_TOKEN, (_, pre, tok) => pre + baseOf(tok));

export function anonymize(rec) {
  if (Array.isArray(rec)) return rec.map(anonymize);
  if (!rec || typeof rec !== "object") return typeof rec === "string" ? stripPaths(rec) : rec;
  const out = {};
  for (const [k, v] of Object.entries(rec)) {
    if (DROP_KEYS.has(k)) continue;
    if (EXEMPT_KEYS.has(k) && typeof v === "string") out[k] = v;
    else if (k === "file" && typeof v === "string") out[k] = v ? baseOf(v) : v;
    else if (v && typeof v === "object") out[k] = anonymize(v);
    else if (typeof v === "string") out[k] = stripPaths(v);
    else out[k] = v;
  }
  return out;
}
