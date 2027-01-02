// SELF-CONTAINMENT: the game directory must be complete on its own.
//
// The invariant, stated as its own acceptance test: **copy the game directory alone to
// another location, with no harness present, and it still compiles and runs.** Directory
// NAME is not the rule — `Game/` is merely preferred for Godot/Unity, and a web
// prototype under `prototypes/<id>/` is perfectly fine. What matters is that the tree is
// separable.
//
// Two directions, both enforced, because either one breaks the move test:
//   OUT → nothing the game needs to build or run may live OUTSIDE its directory.
//   IN  → no harness file may live INSIDE it. Deleting the harness must not break the
//         game, and the game tree must not carry harness state.
//
// THE DECIDABLE CORE IS AN ESCAPING REFERENCE, and it is decided by RESOLVING, not by
// pattern-matching. A candidate path string is extracted only from syntax that actually
// carries a reference (see EXTRACTORS below) and is then resolved against the file's own
// directory; it is a violation only if the result lands outside the game root. That
// ordering is what keeps this free of false positives — a `../` inside a prose comment is
// never extracted in the first place, and a reference that climbs and comes back
// (`../scenes/x.tscn` from a sibling directory) resolves back inside and is allowed.
//
// Engine-internal reference forms are portable BY CONSTRUCTION and are never flagged:
// Godot `res://` and `user://` resolve against project.godot; Unity `Assets/`, `Packages/`
// and `.meta` GUIDs resolve against the project root; a bare npm specifier resolves
// through node_modules. Only a reference that leaves the tree is the defect.
//
// Pure and dependency-free (node builtins only) so the PreToolUse gate can import it.

import { isAbsolute, join, normalize as normPath, posix, relative, resolve } from "node:path";

export const GAME_DIR_NAME_PREFERENCE = { godot: "Game", unity: "Game", web: null };

function fwd(p) {
  return String(p ?? "").replaceAll("\\", "/");
}

// A Windows drive path, a POSIX absolute path, a UNC share, or a file:// URL. Always
// non-portable: it names a location on THIS machine, so the copy resolves nothing.
//
// EXCEPT on the web, where a leading single "/" is a URL path relative to the SERVED ROOT —
// which is the project root, so it travels with the tree. `<script src="/src/main.ts">` is
// exactly how the shipped phaser-vite template loads its entry point; treating it as a
// filesystem escape would have false-blocked every prototype's index.html. (A UNC "//host"
// and a drive path are still absolute everywhere.)
export function isAbsoluteRef(ref, engine = null) {
  const r = fwd(ref);
  if (/^[a-zA-Z]:\//.test(r) || r.startsWith("//") || /^file:\/\//i.test(r)) return true;
  if (!r.startsWith("/")) return false;
  return engine !== "web";
}

// Reference schemes that resolve against the PROJECT ROOT (or a package registry) rather
// than the filesystem, and therefore travel with the tree.
const PORTABLE_SCHEMES = [
  "res://", // Godot: relative to project.godot
  "user://", // Godot: the runtime user-data dir
  "uid://", // Godot 4.4+: resource UID, project-internal
  "http://",
  "https://", // a network URL is not a filesystem escape (a separate concern)
  "data:",
  "#", // in-document anchor
];

export function isPortableScheme(ref) {
  const r = fwd(ref);
  return PORTABLE_SCHEMES.some((s) => r.toLowerCase().startsWith(s));
}

// A bare npm specifier ("phaser", "@scope/pkg", "phaser/src/x") resolves through
// node_modules and travels with package.json. Not a path.
export function isBareSpecifier(ref) {
  const r = fwd(ref);
  return !r.startsWith(".") && !r.startsWith("/") && !isAbsoluteRef(r) && !r.includes(":");
}

// ---- extractors: WHERE a reference can legitimately appear, per engine ----------
//
// Each entry is [regex, groupIndex]. Only these captures become candidates — which is why
// stray `../` in comments, docs and string literals that are not references never reach
// the resolver. Derived from the reference forms the harness itself already parses and
// emits (arch-lint's preload paths, asset-manifest's res:// forms, the export-preset lint,
// engines/web/templates/*/tsconfig.json + vite.config.ts, engines/unity coding-standards
// asmdef references).

const GODOT_EXTRACTORS = [
  [/\b(?:preload|load)\s*\(\s*["']([^"']+)["']/g, 1], // preload("…") / load("…")
  [/\[ext_resource\b[^\]]*\bpath\s*=\s*"([^"]+)"/g, 1], // .tscn/.tres external resources
  [/^\s*(?:export_path|custom_template\/\w+|patch_list)\s*=\s*"([^"]+)"/gm, 1], // export_presets.cfg
  [/^\s*(?:run\/main_scene|application\/config\/icon|boot_splash\/image)\s*=\s*"([^"]+)"/gm, 1],
  [/^\s*[\w/]+\s*=\s*"(\.\.?\/[^"]*)"/gm, 1], // any project.godot setting holding a relative path
];

const UNITY_EXTRACTORS = [
  [/"(?:path|reference|includePlatforms|precompiledReferences)"\s*:\s*"([^"]+)"/g, 1], // .asmdef
  [/<(?:HintPath|ProjectReference\s+Include)>?["']?([^<"']+)/g, 1], // .csproj
  [/^\s*(?:m_\w+|path|assetPath)\s*:\s*(\.\.?\/[^\s#]+)/gm, 1], // ProjectSettings YAML
];

const WEB_EXTRACTORS = [
  [/\bfrom\s+["']([^"']+)["']/g, 1], // import x from "…"
  [/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g, 1], // dynamic import("…")
  [/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g, 1], // require("…")
  [/^\s*import\s+["']([^"']+)["']/gm, 1], // bare side-effect import
  [/"(?:extends|outDir|rootDir|baseUrl|publicDir|root|outFile)"\s*:\s*"([^"]+)"/g, 1], // tsconfig / vite JSON
  [/"[^"]*"\s*:\s*"(?:file|link|portal):([^"]+)"/g, 1], // package.json file:/link: deps
  [/\b(?:root|publicDir|outDir|dir)\s*:\s*["']([^"']+)["']/g, 1], // vite.config.ts options
  [/["'][^"']*["']\s*:\s*(?:path\.resolve|resolve)\([^)]*["']([^"']+)["']/g, 1], // alias: resolve(…, "…")
  [/\b(?:src|href)\s*=\s*["']([^"']+)["']/g, 1], // index.html assets
];

// tsconfig "include"/"paths"/"references" hold ARRAYS, so they are pulled structurally
// rather than by regex — a JSON body is parsed when it parses.
const JSON_ARRAY_KEYS = ["include", "exclude", "files"];

export const EXTRACTORS = {
  godot: GODOT_EXTRACTORS,
  unity: UNITY_EXTRACTORS,
  web: WEB_EXTRACTORS,
};

// Which extractor set applies to a file. A file the engine does not treat as
// reference-bearing yields no candidates at all (and so can never be flagged).
const ENGINE_FILE_PATTERNS = {
  godot: /\.(gd|tscn|tres|cfg|godot|import)$/i,
  unity: /\.(asmdef|asmref|csproj|cs|asset|json|txt)$/i,
  web: /\.(ts|tsx|js|jsx|mjs|cjs|json|html)$/i,
};

export function fileIsReferenceBearing(engine, relPath) {
  const pat = ENGINE_FILE_PATTERNS[engine];
  return Boolean(pat?.test(fwd(relPath)));
}

// Every candidate reference string in `content`, for `engine`.
export function extractRefs(engine, relPath, content) {
  if (!fileIsReferenceBearing(engine, relPath)) return [];
  const text = String(content ?? "");
  const out = [];
  for (const [re, group] of EXTRACTORS[engine] ?? []) {
    re.lastIndex = 0;
    let m = re.exec(text);
    while (m !== null) {
      if (m[group]) out.push(m[group]);
      m = re.exec(text);
    }
  }
  if (/\.json$/i.test(fwd(relPath))) {
    try {
      const obj = JSON.parse(text);
      const visit = (node) => {
        if (!node || typeof node !== "object") return;
        for (const [k, v] of Object.entries(node)) {
          if (JSON_ARRAY_KEYS.includes(k) && Array.isArray(v))
            for (const item of v)
              if (typeof item === "string") out.push(item);
              else if (typeof v === "object") visit(v);
        }
      };
      visit(obj);
    } catch {
      /* not JSON, or malformed — the regex pass already covered it */
    }
  }
  return [...new Set(out)];
}

// THE VERDICT for one reference. `fileRel` is the referring file's path relative to the
// GAME ROOT; the reference resolves against that file's directory, POSIX-style (every
// engine's reference syntax is forward-slashed regardless of host OS).
//
// Returns null when the reference is fine, or { ref, why, resolvesTo }.
export function referenceEscape(ref, fileRel, engine = null) {
  const r = fwd(ref).trim();
  if (!r) return null;
  if (isPortableScheme(r) || isBareSpecifier(r)) return null;
  if (isAbsoluteRef(r, engine))
    return { ref: r, why: "absolute path — names a location on this machine only" };
  if (!r.startsWith(".")) return null; // project-root-relative (Assets/…, src/…, /src/… on web) — internal
  const dir = posix.dirname(fwd(fileRel));
  const resolved = posix.normalize(posix.join(dir === "." ? "" : dir, r));
  if (resolved.startsWith("../") || resolved === "..")
    return {
      ref: r,
      why: "resolves OUTSIDE the game directory",
      resolvesTo: resolved,
    };
  return null;
}

// Every escaping reference a file's content carries. The gate calls this with the payload
// it is about to write; the doctor calls it per file across the tree.
export function escapingReferences(engine, fileRel, content) {
  const out = [];
  for (const ref of extractRefs(engine, fileRel, content)) {
    const esc = referenceEscape(ref, fileRel, engine);
    if (esc) out.push(esc);
  }
  return out;
}

// ---- direction IN: no harness file inside the game tree -------------------------

// Harness-owned names that must never appear INSIDE a game directory. A game carrying
// these is not separable: deleting the harness would take part of the tree with it, and
// the copied game would carry harness state into its new home.
export const HARNESS_INSIDE_NAMES = [
  ".playdreams",
  ".claude",
  "_bmad",
  "harness-dev",
  ".mcp.json",
  "CLAUDE.md",
  "AGENTS.md",
  ".agents",
  ".codex",
];

// Is `rel` (relative to the GAME ROOT) a harness artifact that must not live there?
// Returns the offending name, or null.
export function harnessArtifactInside(rel) {
  const parts = fwd(rel).split("/").filter(Boolean);
  for (const part of parts) if (HARNESS_INSIDE_NAMES.includes(part)) return part;
  return null;
}

// REPO-ROOT mode (an existing game onboarded in place): the repo IS the game root, so the
// harness's root files (CLAUDE.md, .mcp.json, AGENTS.md) can only live inside it, and a nested
// CLAUDE.md/AGENTS.md (or `.claude/`) is Codex's own per-directory config, not a stray
// harness file. What stays decidable is harness STATE nested below the root — a `.playdreams/`,
// `_bmad/` or `harness-dev` directory anywhere under a game folder is always a misplaced write.
// (The root-level copies never reach this: the gate exempts them first.)
export const HARNESS_NESTED_DIRS = [".playdreams", "_bmad", "harness-dev"];

export function harnessArtifactNestedInRepoRoot(rel) {
  const dirs = fwd(rel).split("/").filter(Boolean).slice(0, -1);
  for (const part of dirs) if (HARNESS_NESTED_DIRS.includes(part)) return part;
  return null;
}

// Would a game rooted at `gameRel` (relative to the repo root) CONTAIN the harness?
// This is the reported defect, restated portably: a game dir of "." swallows
// `.playdreams/`, `.claude/` and the rest, so it can never be moved out on its own.
// `presentNames` is the set of entries actually at the repo root.
export function gameRootSwallowsHarness(gameRel, presentNames) {
  if (fwd(gameRel).replace(/\/+$/, "") !== "." && fwd(gameRel) !== "") return null;
  for (const n of HARNESS_INSIDE_NAMES) if (presentNames.has(n)) return n;
  return null;
}

// ---- the name PREFERENCE (advisory, never a block) ------------------------------

export function nameVerdict(engine, gameRel) {
  const want = GAME_DIR_NAME_PREFERENCE[engine];
  const have = fwd(gameRel).replace(/\/+$/, "");
  if (!want || have === want) return { ok: true };
  return {
    ok: false,
    want,
    have,
    reason: `${engine} projects are preferred under "${want}/" (this one is "${have}/") — a preference, not a requirement: what matters is that the directory is self-contained.`,
  };
}

// ---- the move test's static half ------------------------------------------------

// Resolve a path against a root and report whether it stays inside. Used by the doctor to
// check references it finds on disk, and by the copy step to sanity-check the destination.
export function staysInside(root, candidate) {
  const rel = relative(resolve(root), resolve(root, candidate));
  return !(
    rel === ".." ||
    rel.startsWith(`..${normPath("/")}`) ||
    rel.startsWith("../") ||
    isAbsolute(rel)
  );
}

export { join as _join };
