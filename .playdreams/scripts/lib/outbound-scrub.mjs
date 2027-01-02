// THE OUTBOUND GUARD (plan 0.7): the last thing every central telemetry batch passes through before
// the POST. Per-record anonymization (telemetry-anonymize.mjs) is structural and field-aware; this
// is the backstop over the WHOLE serialized batch — every string value, every row, every stream.
// It replaces only the offending text inside a value and never drops a row, so every event still
// arrives. What it removes, and the counts it reports into last-sync.json:
//   path          absolute paths (drive letter, UNC, POSIX, ~/)          -> the basename
//   email         any e-mail address                                     -> [email]
//   user          the machine's git user.name                            -> [user]
//   project       the project's own names (projectNames below)           -> [project]
//   urlCredential user:pass@ in a URL                                    -> [cred]@
//   urlToken      a token-like query parameter's value                   -> [redacted]
//   secret        known key prefixes; long mixed-case high-entropy tokens -> [secret]
// Identity fields the collector needs verbatim (ids, hashes, timestamps, version, the readable
// project label) are exempt by key. Pure apart from the optional git and project-name lookups.
import nodeFs from "node:fs";
import { basename, join, resolve } from "node:path";
import { execFileSync } from "./env-child.mjs";
import { ENGINES, readScopeState, resolveGameRoot } from "./game-dir-config.mjs";
import { ANY_KEY } from "./secret-prefixes.mjs";
import { mainCheckout } from "./worktree-main.mjs";

export const DETECTORS = [
  "path",
  "email",
  "user",
  "project",
  "urlCredential",
  "urlToken",
  "secret",
];
// Exempt by key: ids/hashes the dedupe and joins rely on; machine timestamps; the version string.
// projectToken: the knowledge rows' one-way sha256 token (a typed record must pass byte-identical).
const EXEMPT_KEY =
  /^(eventId|projectId|projectToken|fingerprint|ts|sentAt|version|reporting)$|(^|_)(id|hash|sha\d*|digest|checksum)$|(Id|Hash)$/i;
// Top-level meta exempt by key. payloadOf no longer sends a project name (only projectId); an
// older caller that still passes one keeps the old behaviour.
const EXEMPT_META = new Set(["project"]);
// Fields the reports group by hold harness vocabulary, never project prose: a project name is not
// replaced in them (a project called like a skill must not rename that skill's rows).
const GROUP_KEY =
  /^(kind|docKind|engine|genre|lane|stage|skill|tool|server|provider|model|class|name|via|operation|gate|action|agent|role|taskType|phase|terminal|outcome|verdict|match|reasonCode|failReason|category|severity|channel|point|domain|owner|actor|harnessVersion|engineVersion|os)$/;
// A provider model id (`blackforestlabs/flux-3/image-edit`, `gpt-image-2`) is the dimension cost
// reports group by, so a `model` value of exactly that shape passes verbatim: 1-4 segments of
// [A-Za-z0-9._-], starting with an alphanumeric — no leading slash, drive, `~`, `..` or backslash.
// Anything else in `model` (a real path, a key) is scrubbed like every other string. Before
// v1.167.0 the anonymizer's path rule cut `/flux-3/image-edit` out of the middle, so central holds
// rows like `blackforestlabsimage-edit`; this pins the shape on the last hop as well.
export const MODEL_ID = /^[A-Za-z0-9][\w.-]*(?:\/[A-Za-z0-9][\w.-]*){0,3}$/;
const isModelId = (key, v) =>
  key === "model" &&
  MODEL_ID.test(v) &&
  !v.includes("..") &&
  !SECRET_PREFIX_TEST.test(v) &&
  !v.split("/").some((seg) => seg.length >= 24 && looksSecret(seg));

const URL_CRED = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:"'<>]+(?::[^\s/@"'<>]*)?@/gi;
const URL_RE = /\bhttps?:\/\/[^\s"'<>]+/gi;
const TOKEN_PARAM =
  /([?&])((?:[\w.-]*?)(?:token|key|sig|signature|secret|auth|pass|pwd|session|code|credential|jwt|x-amz-[\w-]+)[\w.-]*)=([^&#\s"'<>]*)/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PATHS = /(^|[\s"'(=,;[])((?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\/(?=[^\s/"']+\/))[^\s"'<>|,;)\]]*)/g;
const SECRET_PREFIX = new RegExp(
  `\\b(?:${ANY_KEY}|eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{5,}|pd-tel-[a-z]+-[0-9a-f]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)`,
  "g",
);
const SECRET_PREFIX_TEST = new RegExp(SECRET_PREFIX.source); // non-global: no lastIndex state
const LONG_TOKEN = /[A-Za-z0-9_+=-]{24,}/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function entropy(s) {
  const freq = new Map();
  for (const c of s) freq.set(c, (freq.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

// A long token reads as a secret when it mixes upper, lower and digits (API keys), or is one
// unbroken alphanumeric run of 32+ with letters and digits (hex/base62 keys) — and is not a UUID.
export function looksSecret(tok) {
  if (UUID.test(tok) || entropy(tok) < 3.5) return false;
  const lower = /[a-z]/.test(tok);
  const upper = /[A-Z]/.test(tok);
  const digit = /\d/.test(tok);
  if (lower && upper && digit) return true;
  return /^[A-Za-z0-9]{32,}$/.test(tok) && digit && (lower || upper);
}

const baseOf = (p) => p.split(/[\\/]/).filter(Boolean).pop() ?? "[path]";
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Scrub one string; `counts` is incremented per replacement. */
export function scrubString(s, counts, { userRes = [], projectRes = [] } = {}) {
  // Count one replacement under `k` and return its text.
  const hit = (k, text) => {
    counts[k] = (counts[k] ?? 0) + 1;
    return text;
  };
  let out = s.replace(URL_CRED, (_, scheme) => hit("urlCredential", `${scheme}[cred]@`));
  out = out.replace(URL_RE, (url) =>
    url.replace(TOKEN_PARAM, (_, sep, name) => hit("urlToken", `${sep}${name}=[redacted]`)),
  );
  out = out.replace(SECRET_PREFIX, () => hit("secret", "[secret]"));
  out = out.replace(EMAIL, () => hit("email", "[email]"));
  out = out.replace(PATHS, (_, pre, p) => hit("path", pre + baseOf(p)));
  for (const re of userRes) out = out.replace(re, () => hit("user", "[user]"));
  for (const re of projectRes) out = out.replace(re, () => hit("project", "[project]"));
  out = out.replace(LONG_TOKEN, (tok) => (looksSecret(tok) ? hit("secret", "[secret]") : tok));
  return out;
}

/** The whole batch, scrubbed: `{ payload, scrubbed: {detector: n}, total }`. Never drops a row. */
export function scrubBatch(payload, { userNames = [], projectNames: names = [] } = {}) {
  const userRes = userNames
    .map((n) => String(n ?? "").trim())
    .filter((n) => n.length >= 3)
    .map((n) => new RegExp(`(?<![A-Za-z0-9])${escapeRe(n)}(?![A-Za-z0-9])`, "gi"));
  const projectRes = projectNameRes(names);
  const counts = {};
  const walk = (v, key, top) => {
    if (typeof v === "string")
      return EXEMPT_KEY.test(key) || (top && EXEMPT_META.has(key)) || isModelId(key, v)
        ? v
        : scrubString(v, counts, { userRes, projectRes: GROUP_KEY.test(key) ? [] : projectRes });
    if (Array.isArray(v)) return v.map((x) => walk(x, key, false));
    if (v && typeof v === "object")
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k, false)]));
    return v;
  };
  const out = Object.fromEntries(Object.entries(payload).map(([k, v]) => [k, walk(v, k, true)]));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { payload: out, scrubbed: counts, total };
}

/** This machine's git user.name (never sent — only used to find and remove it). [] when unknown. */
export function gitUserNames(cwd = ".", exec = execFileSync) {
  try {
    const name = String(
      exec("git", ["config", "user.name"], { cwd, encoding: "utf8", stdio: "pipe" }),
    ).trim();
    return name ? [name] : [];
  } catch {
    return [];
  }
}

// --- the project's own names ------------------------------------------------------------------

// Words that name no project: a name made only of these (with at most one engine or genre id, as in
// `web-game` or `Tower Defense Demo`) is ordinary text, so replacing it would damage every note.
const PLAIN_WORDS = new Set(
  `a an and the my our new old main master dev develop default untitled unnamed temp tmp game games
  app apps demo test tests testing sample example template starter prototype prototypes project
  projects workspace sandbox playground repo code src source build client server frontend backend
  web website mobile desktop android ios phaser three threejs vite html5 harness playdreams studio
  art claude codex civi dani orchestrator`.split(/\s+/),
);
const MIN_NAME_CHARS = 4;
const SEPARATOR = "[\\s_-]*";
const joined = (words) => words.join("").toLowerCase();

let genreNames = null;
// Every genre id segment (`casual/puzzle` -> casual, puzzle), joined; empty when the file is absent.
function genres() {
  if (genreNames) return genreNames;
  const ids = json(readText(new URL("../../genre-ids.json", import.meta.url)))?.ids;
  const parts = (Array.isArray(ids) ? ids : []).flatMap((id) => String(id).split("/"));
  genreNames = new Set(parts.map((s) => joined(s.split("-"))));
  return genreNames;
}

// The words and the gaps between them: "Moon Harbor", moon-harbor and MoonHarbor all split alike.
const splitName = (name) =>
  String(name ?? "")
    .trim()
    .replace(/(\p{Ll})(?=\p{Lu})|(\p{L})(?=\p{N})/gu, "$1$2\0")
    .split(/([^\p{L}\p{N}]+)/u);

function isGeneric(words) {
  const known = (w) => !w || PLAIN_WORDS.has(w) || ENGINES.includes(w) || genres().has(w);
  const rest = words.filter(
    (w) => !PLAIN_WORDS.has(w.toLowerCase()) && !ENGINES.includes(w.toLowerCase()),
  );
  return known(joined(words)) || known(joined(rest));
}

/** One whole-name pattern per usable name, longest first; short and generic names give none. */
function projectNameRes(names) {
  const sources = new Map();
  for (const name of names) {
    const parts = splitName(name);
    const words = parts.filter((p) => /[\p{L}\p{N}]/u.test(p));
    if (joined(words).length < MIN_NAME_CHARS || isGeneric(words)) continue;
    const at = parts.indexOf(words[0]);
    const body = parts.slice(at, parts.lastIndexOf(words.at(-1)) + 1).map((p) => {
      if (words.includes(p)) return escapeRe(p);
      const gap = p.replaceAll("\0", "");
      return /^[\s_-]*$/.test(gap) ? SEPARATOR : `(?:${escapeRe(gap)}|${SEPARATOR})`;
    });
    sources.set(body.join(""), joined(words).length);
  }
  return [...sources]
    .sort((a, b) => b[1] - a[1])
    .map(([src]) => new RegExp(`(?<![\\p{L}\\p{N}])${src}(?![\\p{L}\\p{N}])`, "giu"));
}

function readText(p) {
  try {
    return nodeFs.readFileSync(p, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return "";
  }
}
function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function subdirs(p) {
  try {
    return nodeFs.readdirSync(p).map((n) => join(p, n));
  } catch {
    return [];
  }
}

// config/name (Godot), productName (Unity), the package name without its scope (web).
function engineNames(dir) {
  const godot = /^config\/name\s*=\s*("(?:[^"\\]|\\.)*")/m.exec(
    readText(join(dir, "project.godot")),
  );
  const settings = readText(join(dir, "ProjectSettings", "ProjectSettings.asset"));
  const unity = /^[ \t]*productName:[ \t]*(.+?)[ \t]*$/m.exec(settings)?.[1];
  const pkg = json(readText(join(dir, "package.json")))?.name;
  return [
    godot && (json(godot[1]) ?? godot[1].slice(1, -1)),
    unity && (json(unity) ?? unity.replace(/^(['"])(.*)\1$/, "$2")),
    typeof pkg === "string" && pkg.split("/").pop(),
  ];
}

// The store title per language: title.txt (Google Play), name.txt (App Store).
const storeTitles = (dir) => {
  const meta = join(dir, "fastlane", "metadata");
  return [...subdirs(join(meta, "android")), ...subdirs(meta)].flatMap((locale) =>
    ["title.txt", "name.txt"].map((f) => readText(join(locale, f))),
  );
};

/**
 * Every name this project goes by: its folder and its main checkout's, the name in the scope ledger,
 * the engine project's name and each store title. Never sent, only used to find and remove them;
 * scrubBatch skips the generic and very short ones. A missing or broken file adds nothing.
 */
export function projectNames(root = ".", mainRoot = mainCheckout(root)?.root ?? root) {
  const names = [];
  for (const r of new Set([resolve(root), resolve(mainRoot)])) {
    names.push(basename(r), readScopeState(r)?.project?.name);
    for (const dir of new Set([r, resolve(resolveGameRoot(r))]))
      names.push(...engineNames(dir), ...storeTitles(dir));
  }
  const text = names.filter((n) => typeof n === "string").map((n) => n.trim());
  return [...new Set(text.filter(Boolean))];
}
