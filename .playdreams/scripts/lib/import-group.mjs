import nodePath from "node:path";

// Files that must move TOGETHER. An update that keeps one file at the project's version (a sidecar:
// customized, unknown, a name clash, a merge conflict) must not land a NEW stock file that statically
// imports something the kept version does not provide — the new gallery.js importing
// mountProjectAssets from a project-assets.js that never exported it. holdIncompatible() finds those
// importers (relative ES imports of .js/.mjs files only) so the caller holds them back with their
// dependency. Static text analysis: a namespace or side-effect import needs only the file to exist;
// a named or default import needs that export, and an `export *` the names cannot be read from
// fails closed (held).

// The hold of a file whose new version drops a name a kept file imports (lib/moving-groups.mjs).
export const KEPT_IMPORTER = "kept-importer";
const JS_RE = /\.m?js$/i;
const STRIP_COMMENTS_RE = /\/\*[\s\S]*?\*\/|(^|[^:"'`\\])\/\/[^\n]*/g;

export const stripComments = (src) =>
  String(src ?? "").replace(STRIP_COMMENTS_RE, (_, pre = "") => pre);

const isRelative = (spec) => spec.startsWith("./") || spec.startsWith("../");

function bindingNames(clause) {
  // `{ a, b as c, default as d }` -> the IMPORTED names a, b, default.
  return clause
    .split(",")
    .map((s) =>
      s
        .trim()
        .split(/\s+as\s+/)[0]
        .trim(),
    )
    .filter((s) => s && s !== "type");
}

/** Static relative imports: [{ spec, names: string[] | null }] (null = namespace / side effect). */
export function relativeImports(source) {
  const src = stripComments(source);
  const out = [];
  const fromRe = /\b(import|export)\s+([\w$*\s{},]+?)\s*\bfrom\s*["']([^"'\n]+)["']/g;
  for (const m of src.matchAll(fromRe)) {
    const [, kw, clause, spec] = m;
    if (!isRelative(spec)) continue;
    const c = clause.trim();
    if (/^\*/.test(c)) {
      out.push({ spec, names: null });
      continue;
    }
    const names = [];
    const braces = /\{([^}]*)\}/.exec(c);
    if (braces) names.push(...bindingNames(braces[1]));
    const head = c
      .replace(/\{[^}]*\}/, "")
      .replace(/,/g, " ")
      .trim();
    if (kw === "import" && head && !head.startsWith("*")) names.push("default");
    if (kw === "import" && /\*\s+as\s+\w+/.test(head)) {
      out.push({ spec, names: null });
      continue;
    }
    out.push({ spec, names });
  }
  for (const m of src.matchAll(/\bimport\s*["']([^"'\n]+)["']/g))
    if (isRelative(m[1])) out.push({ spec: m[1], names: null });
  return out;
}

/** The names a module exports, statically: { names: Set, star: boolean }. */
export function exportNames(source) {
  const src = stripComments(source);
  const names = new Set();
  let star = false;
  const declRe =
    /\bexport\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  for (const m of src.matchAll(declRe)) names.add(m[1]);
  for (const m of src.matchAll(/\bexport\s+(?:const|let|var)\s*\{([^}]*)\}/g))
    for (const n of m[1].split(",")) {
      const id = n.split(":").pop().split("=")[0].trim();
      if (id) names.add(id);
    }
  if (/\bexport\s+default\b/.test(src)) names.add("default");
  for (const m of src.matchAll(/\bexport\s*\{([^}]*)\}/g))
    for (const part of m[1].split(",")) {
      const bits = part.trim().split(/\s+as\s+/);
      const exported = (bits[1] ?? bits[0]).trim();
      if (exported) names.add(exported);
    }
  for (const m of src.matchAll(/\bexport\s*\*\s*(as\s+([A-Za-z_$][\w$]*))?\s*from/g)) {
    if (m[2]) names.add(m[2]);
    else star = true;
  }
  return { names, star };
}

export function resolveImport(fromRel, spec) {
  return nodePath.posix.normalize(
    nodePath.posix.join(nodePath.posix.dirname(String(fromRel).replaceAll("\\", "/")), spec),
  );
}

// What an importer needs from `depText` that it does not get: [] when satisfied; null text = gone.
function missingFrom(depText, wants) {
  if (depText == null) return ["(the file itself)"];
  const named = wants.flatMap((w) => w ?? []);
  if (!named.length) return [];
  // An `export *` hides its names: a name not found is missing either way (fail closed).
  const { names } = exportNames(depText);
  return named.filter((n) => !names.has(n));
}

/**
 * The relative imports of `rel` (its text `source`), one row per imported file:
 * [{ dep, missingIn(depText) -> the names that text does not provide }].
 */
export function importGaps(rel, source) {
  if (!JS_RE.test(rel) || source == null) return [];
  const byDep = new Map();
  for (const imp of relativeImports(source)) {
    const dep = resolveImport(rel, imp.spec);
    byDep.set(dep, [...(byDep.get(dep) ?? []), imp.names]);
  }
  return [...byDep].map(([dep, wants]) => ({ dep, missingIn: (text) => missingFrom(text, wants) }));
}

/**
 * proposals: Map rel -> the NEW text a write would land. current(rel): the text that file keeps when
 * not written (null = absent). heldBack: rels kept at the project's version. Returns
 * Map rel -> { dependsOn: string[], missing: string[] } of proposals to hold back too (to a fixpoint:
 * holding one importer back can break the importers of IT).
 */
export function holdIncompatible({ proposals, current, heldBack }) {
  const held = new Map();
  const kept = new Set([...heldBack].map((r) => String(r).replaceAll("\\", "/")));
  const result = (rel) =>
    proposals.has(rel) && !held.has(rel) && !kept.has(rel) ? proposals.get(rel) : current(rel);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [rel, text] of proposals) {
      if (held.has(rel) || kept.has(rel) || !JS_RE.test(rel)) continue;
      const byDep = new Map();
      for (const imp of relativeImports(text)) {
        const dep = resolveImport(rel, imp.spec);
        if (!kept.has(dep) && !held.has(dep)) continue;
        if (!byDep.has(dep)) byDep.set(dep, []);
        byDep.get(dep).push(imp.names);
      }
      const dependsOn = [];
      const missing = [];
      for (const [dep, wants] of byDep) {
        const miss = missingFrom(result(dep), wants);
        if (!miss.length) continue;
        dependsOn.push(dep);
        missing.push(...miss.map((n) => `${n} (${dep})`));
      }
      if (!dependsOn.length) continue;
      held.set(rel, { dependsOn, missing });
      changed = true;
    }
  }
  return held;
}

/** One report line per held importer. */
export function heldGroupLines(held, prefix = "[update]") {
  return [...held].map(([file, h]) =>
    h.rule === KEPT_IMPORTER
      ? `${prefix} HELD BACK for your edit: ${file} — its new version no longer has ${h.missing.join(", ")}, ` +
        `which your ${h.dependsOn.join(", ")} imports. The new version is saved as ${file}.harness-new; ` +
        "change your file first, then adopt it."
      : `${prefix} HELD BACK with its dependency: ${file} — its new version needs ${h.missing.join(", ")}, ` +
        `but ${h.dependsOn.join(", ")} stays at your version. The new version is saved as ${file}.harness-new; ` +
        "resolve the dependency first, then adopt both together.",
  );
}
