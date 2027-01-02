// gdscript-symbols — the ONE place a GDScript static matcher resolves a NAME to the value
// behind it.
//
// THE DEFECT THIS EXISTS FOR. Three separate static matchers, written in one session, were
// each defeated by the same thing: a constant standing where a literal was expected.
//   - player-driven's driver detector saw `load(CONFORMANCE_DRIVER)` and reported the build
//     clean, because it only understood `load("res://…")`.
//   - art-scene-binding's resolver saw `btn.icon = ICON_TEXTURES.get(key)` and called a live,
//     on-screen slot an ORPHAN, because it only understood `= preload("res://…")`.
//   - and each rediscovered the problem in production, then grew its own private hop.
// Two private hops with different rules mean one constant resolves in one checker and not in
// the other, so the SAME script reads clean to one gate and defective to the next. The fix is
// not a better regex per matcher; it is one resolver they share.
//
// SCOPE, stated so nobody mistakes this for an interpreter. It resolves ONE hop: a name to the
// initializer written at its declaration, in the SAME file. No cross-file lookup, no scope
// analysis, no shadowing, no evaluation. That is deliberate — a matcher is a cheap pre-filter,
// and the honest ceiling of a pre-filter is "the name is declared right here". Every resolution
// is purely ADDITIVE: an unresolvable name is left exactly as written, so a resolver failure can
// only ever fail to reveal something, never hide something a literal matcher would have caught.

// `preload("res://…")` / `load("res://…")` — the two ways a GDScript expression names a file.
export const LOAD_PATH_RE = /(?:preload|load)\(\s*"([^"]+)"\s*\)/g;

// A declaration's NAME and the rest of its line: `const X := "…"`, `var x: String = "…"`,
// `@export var x: Texture2D = preload("…")`. `:=` and `: Type =` are both GDScript 4 idiom and
// a matcher that understands only one of them is a matcher with a blind spot.
const DECL_RE =
  /^[ \t]*(?:@export[^\n]*[ \t])?(?:static[ \t]+)?(?:const|var)[ \t]+([A-Za-z_]\w*)[ \t]*(?::[ \t]*[A-Za-z_][\w.]*(?:\[[^\]]*\])?)?[ \t]*:?=[ \t]*(.*)$/gm;

// A string literal ALONE on the right-hand side (a trailing comment is fine). Anything else —
// concatenation, a format call, an interpolation — is not a constant this module claims to know.
const LONE_STRING_RE = /^"([^"\\]*)"[ \t]*(?:#.*)?$/;
const LONE_STRING_SQ_RE = /^'([^'\\]*)'[ \t]*(?:#.*)?$/;

/**
 * Every file-level name whose declared value is a plain string literal: `NAME -> value`.
 * Covers `const` AND `var`, SCREAMING_CASE and ordinary names, `=` and `:=` and `: Type =`.
 * A later redeclaration wins, which matches "the last thing written under this name".
 */
export function stringSymbols(text) {
  const out = new Map();
  for (const m of String(text ?? "").matchAll(DECL_RE)) {
    const rhs = m[2].trim();
    const s = LONE_STRING_RE.exec(rhs) ?? LONE_STRING_SQ_RE.exec(rhs);
    if (s) out.set(m[1], s[1]);
  }
  return out;
}

/**
 * Substitute known string symbols into one line, so a literal-shaped rule matches the constant
 * form too. Purely local: an unknown identifier is left alone, so this can only ever REVEAL a
 * match, never hide one.
 */
export function expandSymbols(line, symbols) {
  if (!symbols || symbols.size === 0) return line;
  return String(line).replace(/\b[A-Za-z_]\w*\b/g, (n) =>
    symbols.has(n) ? `"${symbols.get(n)}"` : n,
  );
}

/**
 * The initializer expression of `const NAME = …` / `var NAME = …`, spanning lines until its
 * brackets balance (a preload TABLE is the common case and is written over many lines).
 * Returns "" when the symbol is not declared in this file.
 */
export function symbolInitializer(text, name) {
  const decl = new RegExp(`(?:^|\\n)\\s*(?:@export\\s+)?(?:const|var)\\s+${name}\\b[^=\\n]*=`, "m");
  const s = String(text ?? "");
  const m = decl.exec(s);
  if (!m) return "";
  let depth = 0;
  let out = "";
  for (let i = m.index + m[0].length; i < s.length; i++) {
    const c = s[i];
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
    else if (c === "\n" && depth <= 0) break;
    out += c;
  }
  return out;
}

/** The file paths a single expression names directly. */
export const loadPathsIn = (expr) =>
  [...String(expr ?? "").matchAll(LOAD_PATH_RE)].map((m) => m[1]);

/**
 * Identifiers an expression could be resolved THROUGH, most-likely-first: SCREAMING_CASE names
 * (the idiomatic holder of a preload table) before ordinary ones.
 */
export function identifiersIn(expr) {
  const all = [...String(expr ?? "").matchAll(/\b([A-Za-z_]\w*)\b/g)].map((m) => m[1]);
  const skip = new Set(["get", "null", "self", "true", "false", "if", "else", "return", "new"]);
  const names = [...new Set(all)].filter((n) => !skip.has(n));
  return [
    ...names.filter((n) => /^[A-Z][A-Z0-9_]*$/.test(n)),
    ...names.filter((n) => !/^[A-Z][A-Z0-9_]*$/.test(n)),
  ];
}

/**
 * The files an expression resolves to: the literals it names outright, else the literals inside
 * the initializer of the first identifier that holds any. ONE hop, in this file only.
 */
export function resolveLoadPaths(text, expr) {
  const direct = loadPathsIn(expr);
  if (direct.length) return direct;
  for (const ident of identifiersIn(expr)) {
    const via = loadPathsIn(symbolInitializer(text, ident));
    if (via.length) return via;
  }
  return [];
}
