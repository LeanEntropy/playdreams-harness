// The FORBIDDEN-ABSENT half of the Tier-0.5 package audit, extracted from audit-package.mjs to keep
// that module under the 300-line cap. PURE; re-exported from audit-package.mjs for existing callers.
import { globAnchor, godotGlobMatches } from "./lint-export-presets.mjs";

const fwd = (p) => String(p || "").replaceAll("\\", "/");

// ── the FORBIDDEN-ABSENT half (PURE) ───────────────────────────────────────────────────────────────
// The required-present audit (audit-package.mjs) answers "did everything that must ship, ship?". It cannot answer
// the other half — "did anything that must NOT ship, ship?" — and that half is where a desktop level
// editor rode into the player package for several releases. Verifying it by INSPECTING the
// `exclude_filter` string is worthless: a pattern-only check passed on the tree that was actively
// shipping the editor, because Godot anchors filter tokens at the first path segment (see
// lint-export-presets.mjs) and `tools/*` matches nothing when the tree lives at `dev/tools/`.
//
// So this reads the BUILT artifact's entries, exactly like the required-present half, and asserts the
// declared forbidden roots are absent from them. Declaration is a PLACE, not a pattern: the project
// names the dev roots that must never be packaged, and the audit proves each one's absence in the
// bytes that shipped.

// An AAB entry → its res-relative path, or null when the entry is not game data (native libs, dex,
// resources.pb). Godot's gradle-AAB layout puts game data under `<pack>/assets/<res-path>`.
export function resRelativeEntry(entry) {
  const m = /^(?:[^/]+\/)?assets\/(.+)$/.exec(fwd(entry));
  return m ? m[1] : null;
}

// Normalize a declared forbidden root to a res-relative prefix. Accepts `res://tools`, `tools/`,
// `tools/*` and `tools` alike; a trailing glob is stripped because a declaration names a PLACE.
export function normalizeForbiddenRoot(decl) {
  const t = String(decl ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^res:\/\//, "")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .replace(/\/?\*+$/, "")
    .replace(/\/+$/, "");
  return t || null;
}

// Does a res-relative path fall inside a forbidden root? Directory-boundary aware (`tools` never
// matches `toolsmith/`) and case-insensitive (Godot's own matching is, and Windows checkouts are).
export function underRoot(resPath, root) {
  const p = String(resPath ?? "").toLowerCase();
  const r = String(root ?? "").toLowerCase();
  if (!p || !r) return false;
  return p === r || p.startsWith(`${r}/`);
}

// Roots that are dev-only often enough to be worth SAYING something about, but not worth BLOCKING an
// undeclared project over — a project may legitimately ship a directory called `tests`. These produce
// warnings; only explicitly declared roots block. Nothing here is a substitute for declaring.
export const SUSPECT_ROOTS = ["addons/gut", "dev", "devtools", "tools", "tests"];

// PURE: given the declared forbidden roots, the packaged entries, and (optionally) the presets' own
// exclude tokens, report what shipped that must not have. When a root IS packaged and the presets
// carry a token that was plainly MEANT to cover it but does not match, the anchoring diagnosis is
// attached — that is the difference between "something leaked" and "here is why your filter missed".
export function auditForbidden(forbiddenRoots, entries, { excludePatterns = [] } = {}) {
  const roots = (forbiddenRoots || []).map(normalizeForbiddenRoot).filter(Boolean);
  const resPaths = [];
  for (const e of entries || []) {
    const r = resRelativeEntry(e);
    if (r) resPaths.push(r);
  }
  const forbidden = [];
  for (const root of roots) {
    const hits = resPaths.filter((p) => underRoot(p, root));
    if (!hits.length) continue;
    // Which declared exclude token was AIMING at this tree but failed to match it? The signature of
    // the anchoring trap: the token's literal anchor names a directory that IS in the leaked path,
    // yet the token matches none of the leaked entries — i.e. the tree is nested deeper than the
    // token's first segment. That is the diagnosis, not a guess.
    const nearMiss = excludePatterns.find((tok) => {
      const anchor = globAnchor(tok);
      if (!anchor.length) return false;
      if (hits.some((p) => godotGlobMatches(tok, p))) return false;
      const wanted = anchor.map((s) => s.toLowerCase());
      return hits.some((p) => {
        const segs = p.toLowerCase().split("/");
        return wanted.every((w) => segs.includes(w));
      });
    });
    forbidden.push({
      type: "forbidden",
      item: root,
      count: hits.length,
      samples: hits.slice(0, 5),
      detail:
        `forbidden root '${root}' IS packaged (${hits.length} entr${hits.length === 1 ? "y" : "ies"})` +
        (nearMiss
          ? ` — exclude_filter has '${nearMiss}', which Godot anchors at the FIRST path segment and so does not match '${hits[0]}'`
          : " — no exclude_filter token matches it"),
    });
  }
  const warnings = [];
  for (const root of SUSPECT_ROOTS) {
    if (roots.some((r) => underRoot(root, r) || underRoot(r, root))) continue; // already declared
    const hits = resPaths.filter((p) => underRoot(p, root));
    if (!hits.length) continue;
    warnings.push({
      type: "suspect-root",
      item: root,
      detail: `'${root}' is packaged (${hits.length} entries, e.g. ${hits[0]}) and is dev-only in most projects — declare it under release.forbiddenPackagePaths to make its absence a blocking check`,
    });
  }
  return { ok: forbidden.length === 0, forbidden, warnings, checked: roots.length, roots };
}
