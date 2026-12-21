// FIELD FINDING RULES — what a research note's one `finding:` line may carry out of a project: its
// cited sources' URLs and titles, the review-by date its class sets, and the finding envelope's own
// checks. PURE and zero-dep apart from claim-shapes.mjs (itself pure): the telemetry worker imports
// this module, so the client and the collector apply the same URL rules (fingerprint-vectors.json
// pins both). Every rule REFUSES, never rewrites; a refused source makes the finding local-only.
//
// The project-name check needs the project's leak inventory, which only the client has: it is
// `sourceLeakRefusals(url, leak)`, with `leak(text) -> hit|null` passed in (lesson-leak.mjs findLeak).
import { shapeRefusals } from "./claim-shapes.mjs";

export const FINDING_PROOF = "sourced";
export const FINDING_CLASSES = ["market", "engine", "design"];
// market data ages in 6 months, engine facts in 12; design principles are evergreen (null).
export const REVIEW_MONTHS = { market: 6, engine: 12, design: null };
export const SOURCES_MAX = 5;
export const SOURCE_URL_MAX = 500;
export const TITLE_MAX = 120;
export const SOURCE_KEYS = ["accessed", "title", "url"];
export const UNLISTED_FLAG = "unlisted-source";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const URI_REASON = "the claim holds a URI";

// The outbound scrub's URL and secret patterns (outbound-scrub.mjs), copied because that module
// spawns git and cannot load in the worker. research-finding.test.mjs pins the two to agree.
const URL_CRED = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:"'<>]+(?::[^\s/@"'<>]*)?@/i;
const TOKEN_PARAM =
  /[?&](?:[\w.-]*?)(?:token|key|sig|signature|secret|auth|pass|pwd|session|code|credential|jwt|x-amz-[\w-]+)[\w.-]*=/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const SECRET_PREFIX =
  /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})/;
const LONG_TOKEN = /[A-Za-z0-9_+=-]{24,}/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A 20+ run of base64 or hex: all hex, or letters mixed with digits (URL separators split runs).
const KEY_RUN = /[A-Za-z0-9+=]{20,}/g;

function entropy(s) {
  const freq = new Map();
  for (const c of s) freq.set(c, (freq.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}
function looksSecret(tok) {
  if (UUID.test(tok) || entropy(tok) < 3.5) return false;
  const lower = /[a-z]/.test(tok);
  const upper = /[A-Z]/.test(tok);
  const digit = /\d/.test(tok);
  if (lower && upper && digit) return true;
  return /^[A-Za-z0-9]{32,}$/.test(tok) && digit && (lower || upper);
}
const keyRun = (s) =>
  [...s.matchAll(KEY_RUN)].some(
    ([r]) => /^[0-9a-f]+$/i.test(r) || (/[0-9]/.test(r) && /[A-Za-z]/.test(r)),
  ) || [...s.matchAll(LONG_TOKEN)].some(([t]) => looksSecret(t));

/** IPv6 text (no brackets) -> 8 numeric groups, or null when it does not parse. A trailing dotted
 * IPv4 tail counts as the last two groups. */
function v6Groups(v6) {
  let t = v6;
  const tail = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(t);
  if (tail) {
    const b = tail.slice(2).map(Number);
    if (b.some((x) => x > 255)) return null;
    t = `${tail[1]}${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`;
  }
  const halves = t.split("::");
  if (halves.length > 2) return null;
  const part = (x) => (x ? x.split(":") : []);
  const [head, rest] = [part(halves[0]), part(halves[1])];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array(fill).fill("0"), ...rest];
  if (all.length !== 8 || all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => Number.parseInt(g, 16));
}

const v4Of = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/**
 * True for a loopback, private, link-local, CGNAT, unspecified or reserved IP literal (IPv4 or
 * bracketed IPv6). IPv4 carried inside IPv6 — mapped (::ffff:a.b.c.d), compatible (::a.b.c.d) and
 * NAT64 (64:ff9b::/96) — is judged by the IPv4 rules. An IPv6 literal that does not parse counts as
 * private (refused).
 */
export function privateAddress(host) {
  const h = String(host ?? "").toLowerCase();
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (!h.startsWith("[")) return false;
  const g = v6Groups(h.slice(1, -1));
  if (!g) return true;
  const zeros = (n) => g.slice(0, n).every((x) => x === 0);
  if (zeros(7) && g[7] <= 1) return true; // :: and ::1
  if ((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80) return true; // ULA, link-local
  if (zeros(5) && g[5] === 0xffff) return privateAddress(v4Of(g[6], g[7])); // mapped
  if (zeros(6)) return privateAddress(v4Of(g[6], g[7])); // compatible
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0))
    return privateAddress(v4Of(g[6], g[7])); // NAT64
  return false;
}

// Reserved or internal-only DNS suffixes: a source on one of them is never a public report.
const INTERNAL_SUFFIXES = [
  "localhost",
  "internal",
  "local",
  "lan",
  "corp",
  "home",
  "intranet",
  "localdomain",
  "home.arpa",
  "test",
  "invalid",
  "example",
];
const internalHost = (host) => INTERNAL_SUFFIXES.some((x) => host === x || host.endsWith(`.${x}`));

/** Why a source URL cannot travel — [] when it can. The project-name check is separate. */
export function sourceUrlRefusals(url) {
  const s = String(url ?? "");
  const out = [];
  if (!s || /[\s]/.test(s)) out.push("the source URL is empty or spans more than one token/line");
  if (s.length > SOURCE_URL_MAX)
    out.push(`the source URL is longer than ${SOURCE_URL_MAX} characters`);
  let u = null;
  try {
    u = new URL(s);
  } catch {
    out.push("the source URL does not parse");
  }
  if (u) {
    if (u.protocol !== "https:" && u.protocol !== "http:")
      out.push(`the source URL scheme ${u.protocol} is not http(s)`);
    if (u.username || u.password || URL_CRED.test(s)) out.push("the source URL holds user info");
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    if (internalHost(host)) out.push("the source URL host is a reserved or internal name");
    else if (privateAddress(host)) out.push("the source URL host is a private or loopback address");
    else if (!host.startsWith("[") && !host.includes("."))
      out.push("the source URL host is a single-label name");
  }
  if (TOKEN_PARAM.test(s)) out.push("the source URL holds a token-like query parameter");
  if (EMAIL.test(s)) out.push("the source URL holds an email address");
  if (SECRET_PREFIX.test(s) || keyRun(s)) out.push("the source URL holds a key-like run");
  return [...new Set(out)];
}

const decode = (s) => {
  try {
    return decodeURIComponent(String(s).replace(/\+/g, " "));
  } catch {
    return String(s);
  }
};

/**
 * Why a source URL names the project — [] when it does not. `leak(text)` -> hit|null (the client's
 * lesson-leak inventory). Host, path, query and fragment are each percent-decoded and also read with
 * their separators as spaces, so `aurora-drift`, `aurora_drift` and `%41urora` all count.
 */
export function sourceLeakRefusals(url, leak) {
  if (typeof leak !== "function") return [];
  let parts = [String(url ?? "")];
  try {
    const u = new URL(String(url));
    parts = [u.hostname, u.pathname, u.search, u.hash];
  } catch {
    /* an unparsable URL is refused by sourceUrlRefusals; scan it whole */
  }
  for (const p of parts) {
    const d = decode(p);
    for (const text of [d, d.replace(/[-_.+/=&?#]+/g, " ")]) {
      const hit = leak(text);
      if (hit) return [`the source URL names project content — "${hit.token}" (${hit.kind})`];
    }
  }
  return [];
}

/** Why a source title cannot travel — the claim's shape refusals minus the URI shape, one line. */
export function titleRefusals(title) {
  const s = String(title ?? "");
  const out = [];
  if (typeof title !== "string" || !s.trim()) out.push("the source title is empty");
  if (/[\r\n]/.test(s)) out.push("the source title spans more than one line");
  if (s.length > TITLE_MAX) out.push(`the source title is longer than ${TITLE_MAX} characters`);
  if (/```|~~~/.test(s)) out.push("the source title holds a code fence");
  for (const why of shapeRefusals(s))
    if (why !== URI_REASON) out.push(why.replace("the claim", "the source title"));
  return out;
}

/** The registrable domain of a URL ("www.gdconf.com" -> "gdconf.com"), "" when unparsable. */
export function registrableDomain(url) {
  let host = "";
  try {
    host = new URL(String(url)).hostname.toLowerCase();
  } catch {
    return "";
  }
  const labels = host.replace(/\.$/, "").split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const [sld, tld] = labels.slice(-2);
  const keep = tld.length === 2 && ["ac", "co", "com", "edu", "gov", "net", "org"].includes(sld);
  return labels.slice(keep ? -3 : -2).join(".");
}

/** `["unlisted-source"]` when a cited source sits outside the role's trusted list; [] with no list. */
export function trustFlags(role, sources, trusted) {
  const list = Array.isArray(trusted?.[role]) ? trusted[role].map((d) => String(d)) : null;
  if (!list?.length) return []; // no list, or an empty one the owner has not filled yet
  const ok = (url) => {
    const host = (() => {
      try {
        return new URL(String(url)).hostname.toLowerCase();
      } catch {
        return "";
      }
    })();
    return list.some((d) => host === d || host.endsWith(`.${d}`));
  };
  return (sources ?? []).every((s) => ok(s?.url)) ? [] : [UNLISTED_FLAG];
}

/** `YYYY-MM-DD` plus `months` (clamped to the month's last day), or null for a bad input. */
export function addMonths(ymd, months) {
  if (!DATE_RE.test(String(ymd ?? "")) || !Number.isInteger(months)) return null;
  const [y, m, d] = ymd.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

/** The review-by date a finding class sets from `accessed`: a date, or null (design). */
export const reviewByDate = (cls, accessed) =>
  REVIEW_MONTHS[cls] == null ? null : addMonths(accessed, REVIEW_MONTHS[cls]);

const exact = (o, keys) =>
  !!o &&
  typeof o === "object" &&
  !Array.isArray(o) &&
  Object.keys(o).sort().join(",") === [...keys].sort().join(",");

/**
 * Every finding-only error of an envelope (`record.kind === "finding"`): proof `sourced`, a class,
 * 1–5 cited sources whose URLs and titles pass, accessed dates not after `today`, one `source`
 * evidence entry per source in order, and a review-by date that fits the class. Pure.
 */
export function findingErrors(record, meta, { today } = {}) {
  const out = [];
  if (meta?.proof !== FINDING_PROOF) out.push(`a finding's meta.proof must be "${FINDING_PROOF}"`);
  if (!FINDING_CLASSES.includes(meta?.class))
    out.push(`meta.class must be one of ${FINDING_CLASSES.join("|")}`);
  const src = meta?.sources;
  if (!Array.isArray(src) || src.length < 1 || src.length > SOURCES_MAX)
    return [...out, `meta.sources must hold 1..${SOURCES_MAX} sources`];
  for (const [i, s] of src.entries()) {
    if (!exact(s, SOURCE_KEYS)) {
      out.push(`meta.sources[${i}] keys must be url,title,accessed`);
      continue;
    }
    for (const why of [...sourceUrlRefusals(s.url), ...titleRefusals(s.title)])
      out.push(`meta.sources[${i}]: ${why}`);
    if (!DATE_RE.test(String(s.accessed))) out.push(`meta.sources[${i}].accessed must be a date`);
    else if (today && s.accessed > today) out.push(`meta.sources[${i}].accessed is in the future`);
  }
  const ev = Array.isArray(record?.evidence) ? record.evidence : [];
  if (ev.length !== src.length || ev.some((e, i) => e?.ref !== src[i]?.url))
    out.push("every meta.sources URL must be an evidence ref, one to one and in order");
  if (ev.some((e) => e?.type !== "source" || e?.outcome !== FINDING_PROOF))
    out.push('a finding\'s evidence is type "source", outcome "sourced"');
  const rb = record?.reviewBy;
  if (meta?.class === "design" ? rb !== null : !DATE_RE.test(String(rb ?? "")))
    out.push(
      meta?.class === "design"
        ? "a design finding is evergreen: reviewBy null"
        : "a market or engine finding needs a reviewBy date",
    );
  return out;
}
