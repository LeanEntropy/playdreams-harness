// THE OUTBOUND SHAPE LIST — what a one-line claim may NOT look like before it leaves a project.
// A backstop, not proof of safety: paths, file names, URIs, addresses, secret shapes and code
// syntax are refused by NAME, never rewritten. An engine API name in prose (`move_and_slide()`,
// `CanvasItem`) is public and passes; anything closer to project code is refused. The list is
// PINNED (claim-shapes.test.mjs enumerates it): widening or narrowing it is a reviewed decision.
// Pure, zero-dep — the nomination validator and the lesson stager both call it.

// Public product names that look like a file name or a path, and pass.
// biome-ignore format: one pinned list
export const PUBLIC_NAMES = [
  "three.js", "node.js", "vue.js", "next.js", "nuxt.js", "p5.js", "d3.js", "pixi.js", "babylon.js",
  "phaser.js", "chart.js", "socket.io", "and/or", "either/or", "ui/ux", "i/o", "a/b",
];

// A word ending in one of these is a file name.
// biome-ignore format: one pinned list
export const FILE_EXTS = [
  "gd", "gdshader", "shader", "cs", "tscn", "tres", "scn", "res", "godot", "prefab", "unity", "asset",
  "mat", "anim", "controller", "js", "mjs", "cjs", "ts", "tsx", "jsx", "json", "jsonl", "yaml", "yml",
  "toml", "md", "txt", "csv", "png", "jpg", "jpeg", "webp", "svg", "gif", "wav", "ogg", "mp3", "glb",
  "gltf", "fbx", "obj", "blend", "py", "sh", "ps1", "bat", "cmd", "exe", "dll", "html", "css", "xml",
  "ini", "cfg", "env", "log", "zip", "ttf", "otf", "sql", "db", "lock",
];

// Top-level domains that make `word.tld` a host name.
// biome-ignore format: one pinned list
const TLDS = [
  "com", "org", "net", "io", "dev", "gg", "co", "app", "ai", "edu", "gov", "info", "biz", "xyz",
  "me", "tv", "us", "uk", "de", "fr", "jp", "cn", "ru", "eu", "ca", "au", "ly", "cloud", "site",
  "online", "store", "tech", "games", "local", "internal",
];

const stripPublic = (s) => {
  let out = s;
  for (const n of PUBLIC_NAMES)
    out = out.replace(new RegExp(n.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"), "gi"), " ");
  return out;
};

const FILE_RE = new RegExp(`[\\w-]\\.(?:${FILE_EXTS.join("|")})(?![\\w-])`, "i");
const PATH_RE = /[A-Za-z_][\\/][A-Za-z_]/;
const SCHEME_RE = /\b[a-z][a-z0-9+.-]*:\/\//i;
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const HOST_RE = new RegExp(`\\b(?:[a-z0-9-]+\\.)+(?:${TLDS.join("|")})\\b`, "i");
const SECRET_NAME_RE = /\b[A-Z][A-Z0-9_]+(?:KEY|SECRET|TOKEN|PASSWORD)S?\b/;
const RUN_RE = /[A-Za-z0-9+/=_-]{20,}/g;
const ASSIGN_RE = /(?<![\w.])[A-Za-z_]\w*(?:\.\w+)*\s*(?::=|\+=|-=|(?<![=!<>:])=(?![=>]))\s*\S/;
const SQL_RE = /\b(?:SELECT\b[\s\S]*\bFROM|INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\w+\s+SET)\b/;
const KEYWORD_CODE_RE =
  /\b(?:(?:func|def|function|fn)\s+\w+\s*\(|class\s+\w+\s*(?:[:({]|extends\b)|return\s+(?:[\w.]+\s*(?:;|$)|[\d([{"'-]|true\b|false\b|null\b|nil\b|self\b))/;
const BRACE_RE = /[{}]/;
// A call on a call's result (`get_tree().create_timer(`): project code, not an API name in prose.
const CALL_CHAIN_RE = /\w\([^()]*\)\.\w+\s*\(/;
// A PowerShell cmdlet (Verb-Noun with an approved verb).
const CMDLET_RE =
  /\b(?:Get|Set|New|Remove|Add|Clear|Copy|Move|Rename|Invoke|Start|Stop|Out|Write|Read|Import|Export|Select|Where|ForEach|Test|Join|Split|ConvertTo|ConvertFrom|Expand|Compress|Push|Pop)-[A-Z][A-Za-z]+\b/;
// Zero-width, joiner, bidi-control and BOM characters: they hide a token from every other check.
const INVISIBLE_RE = /[­᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/u;
/** A word mixing Latin letters with Cyrillic or Greek ones (a homoglyph spelling). */
const mixedScript = (raw) =>
  (raw.match(/[\p{L}\p{M}]+/gu) ?? []).some(
    (w) => /\p{Script=Latin}/u.test(w) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(w),
  );

/** A 20+ char run of base64 or hex: all hex, or mixing letters and digits. */
function hasKeyRun(s) {
  for (const m of s.matchAll(RUN_RE)) {
    const run = m[0];
    if (/^[0-9a-f]+$/i.test(run)) return true;
    if (/[0-9]/.test(run) && /[A-Za-z]/.test(run)) return true;
  }
  return false;
}

// The pinned shapes, in report order: [reason, test(text-with-public-names-removed, raw)].
export const SHAPES = [
  ["the claim holds a relative path", (s) => PATH_RE.test(s)],
  ["the claim holds a file name", (s) => FILE_RE.test(s)],
  ["the claim holds a URI", (_s, raw) => SCHEME_RE.test(raw)],
  ["the claim holds an email address", (_s, raw) => EMAIL_RE.test(raw)],
  ["the claim holds a host name", (s) => HOST_RE.test(s)],
  ["the claim holds a secret name", (_s, raw) => SECRET_NAME_RE.test(raw)],
  ["the claim holds a key-like run of base64 or hex", (_s, raw) => hasKeyRun(raw)],
  ["the claim holds an assignment", (_s, raw) => ASSIGN_RE.test(raw)],
  ["the claim holds SQL", (_s, raw) => SQL_RE.test(raw)],
  ["the claim holds code syntax", (_s, raw) => KEYWORD_CODE_RE.test(raw)],
  ["the claim holds a brace", (_s, raw) => BRACE_RE.test(raw)],
  ["the claim holds a call chain", (_s, raw) => CALL_CHAIN_RE.test(raw)],
  ["the claim holds a PowerShell cmdlet", (_s, raw) => CMDLET_RE.test(raw)],
  ["the claim holds invisible characters", (_s, raw) => INVISIBLE_RE.test(raw)],
  ["the claim holds a word mixing scripts", (_s, raw) => mixedScript(raw)],
];

/** Every shape refusal for one claim — [] when none applies. Pure; never throws. */
export function shapeRefusals(claim) {
  const raw = String(claim ?? "");
  const s = stripPublic(raw);
  return SHAPES.filter(([, t]) => t(s, raw)).map(([why]) => why);
}
