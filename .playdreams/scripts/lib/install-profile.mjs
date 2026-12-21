// THE INSTALL PROFILE: what an install ships beyond "which engine" (lib/engine-files.mjs).
// `full` (config.json installProfile absent) is the whole harness, exactly as before. A named
// profile ships `.playdreams/profiles/<p>/profile.json`'s file set and nothing else: today only
// `art` (the art studio: the playdreams server's pd/chat/studio/art/assets groups, Jen's art variant,
// the art skills and hooks; no engine, no gates, no _bmad, no Civi or Dani).
//
// The file set is COMPUTED, not hand-listed: the profile names entry points (scripts, hooks, docs),
// and the set is their closure over the managed source files — static and literal dynamic imports,
// `new URL("lit", import.meta.url)`, and literal file names a module joins onto its own dir or names
// repo-relative (".playdreams/scripts/x.mjs", the spawned-child form). Text entries (the persona,
// skills, CLAUDE.md, commands) add every `.playdreams/...` path and `_doc.md` they mention. The
// profile's `exclude` prefixes and its `hooks` allowlist always win. The install test pins the result.
//
// LEAF module: node builtins only.
import { createHash } from "node:crypto";
import nodePath from "node:path";

export const PROFILES = ["full", "art"];
export const profileDir = (p) => `.playdreams/profiles/${p}`;
const norm = (p) =>
  String(p ?? "")
    .replaceAll("\\", "/")
    .replace(/^\.\//, "");
const posix = nodePath.posix;

/** The content hash install-into uses (BOM, CRLF and outer whitespace ignored). */
export const hashOf = (text) =>
  createHash("sha256")
    .update(String(text).replace(/^﻿/, "").replace(/\r\n/g, "\n").trim())
    .digest("hex");

/** config.json → "art" | "full". Absent, empty or unknown means `full`. */
export function profileOf(config) {
  const p = config?.installProfile;
  return typeof p === "string" && PROFILES.includes(p) ? p : "full";
}

/** The parsed profile.json for a named profile, or null for `full` / unknown / unreadable. */
export function readProfile(fsLike, root, name) {
  if (name === "full" || !PROFILES.includes(name)) return null;
  try {
    const rel = `${profileDir(name)}/profile.json`;
    return JSON.parse(fsLike.readFileSync(nodePath.join(root, rel), "utf8"));
  } catch {
    return null;
  }
}

const JS_RE = /\.(mjs|js)$/;
const STATIC_RES = [
  /(?:^|[\s;}])(?:import|export)\s[^;]*?\sfrom\s*["']([^"'\n]+)["']/g,
  /(?:^|[\s;}])import\s*["']([^"'\n]+)["']/g,
];
const DYNAMIC_RE = /\bimport\(\s*["']([^"'\n]+)["']\s*\)/g;
const URL_RE = /new URL\(\s*["']([^"'\n]+)["']\s*,\s*import\.meta\.url\s*\)/g;
const LIT_RE = /["'`]((?:\.{1,2}\/)?[\w@./-]+\.(?:mjs|js|json|html|css|svg|png|py))["'`]/g;
const REPO_RE = /["'`](\.playdreams\/[\w@./-]+\.[a-z]+)["'`]/g;
const TEXT_RE = /(\.playdreams\/[\w@./-]*[\w/])|(?:^|[\s`(/])(_[\w-]+\.md)\b/g;

/**
 * Every reference a JS module's source makes: `imports` (static: must resolve), `lazy` (literal
 * dynamic imports: followed when allowed, dropped otherwise), `files` (literals relative to the
 * module's dir) and `repo` (repo-relative `.playdreams/...` literals).
 */
export function jsRefs(src) {
  const imports = [];
  for (const re of STATIC_RES) for (const m of src.matchAll(re)) imports.push(m[1]);
  const lazy = [...src.matchAll(DYNAMIC_RE)].map((m) => m[1]);
  const files = [...src.matchAll(URL_RE)].map((m) => m[1]);
  for (const m of src.matchAll(LIT_RE)) files.push(m[1]);
  const repo = [...src.matchAll(REPO_RE)].map((m) => m[1]);
  return { imports, lazy, files, repo };
}

/**
 * The profile's file set over `candidates` (managed source rels). → { files: Set, missing: [] }
 * where `missing` names a static import that resolves to no candidate or to an excluded file.
 * A hook file a shipped module STATICALLY imports ships as a library (it is not wired); any other
 * hook ships only when the profile's `hooks` lists it.
 */
export function profileFileSet(fsLike, sourceRoot, profile, candidates) {
  const cand = new Set([...candidates].map(norm));
  const excluded = (rel, library) =>
    (profile.exclude ?? []).some((x) => rel === x || rel.startsWith(x)) ||
    (!library &&
      /^\.playdreams\/hooks\/[^/]+\.mjs$/.test(rel) &&
      !(profile.hooks ?? []).includes(posix.basename(rel)));
  const files = new Set();
  const missing = [];
  const queue = [];
  const add = (rel, library = false) => {
    const r = norm(rel);
    if (!cand.has(r) || excluded(r, library) || files.has(r)) return false;
    files.add(r);
    queue.push(r);
    return true;
  };
  const read = (rel) => {
    try {
      return String(fsLike.readFileSync(nodePath.join(sourceRoot, rel), "utf8"));
    } catch {
      return "";
    }
  };
  for (const e of profile.include ?? []) {
    const r = norm(e);
    if (r.endsWith("/")) for (const c of cand) c.startsWith(r) && add(c);
    else if (!add(r) && !cand.has(r)) missing.push(`include ${r}`);
  }
  for (const e of profile.entries ?? []) if (!add(e)) missing.push(`entry ${norm(e)}`);
  const docDir = ".playdreams/agent-extensions/";
  while (queue.length) {
    const rel = queue.shift();
    const src = read(rel);
    const dir = posix.dirname(rel);
    if (!JS_RE.test(rel)) {
      if (!(profile.textEntries ?? []).some((t) => rel === t || rel.startsWith(t))) continue;
      for (const m of src.matchAll(TEXT_RE)) {
        add(m[1] ? m[1] : `${docDir}${m[2]}`);
      }
      continue;
    }
    const { imports, lazy, files: lits, repo } = jsRefs(src);
    const at = (s) => posix.normalize(posix.join(dir, s));
    for (const s of imports) {
      if (s.startsWith("node:") || !s.startsWith(".")) continue;
      if (!add(at(s), true) && !files.has(at(s))) missing.push(`${rel} -> ${at(s)}`);
    }
    for (const s of lazy) if (s.startsWith(".")) add(at(s));
    for (const s of lits) add(at(s));
    for (const s of repo) add(s);
  }
  return { files, missing };
}

const PERSONA_RE = /^\.playdreams\/(?:(engines|profiles)\/[^/]+\/)?personas\/([^/]+)\/agent\.md$/;
const SKILL_RE = /^\.playdreams\/(?:engines\/[^/]+\/)?skills\/([^/]+)\//;
const CONTEXT_RE = /^\.playdreams\/(?:engines\/[^/]+\/)?contexts\/([^/]+)$/;

/**
 * The canonical sources a project on a named profile projects: its own persona overlays
 * (`profiles/<p>/personas/<name>/agent.md`, replacing the shared persona of that name) plus only the
 * agents/skills/contexts the profile lists. `full` (or the harness repo, which passes "full") → the
 * sources unchanged. `personaOverlays` = the overlay paths found on disk.
 */
export function profileSources(sources, name, profile, personaOverlays = []) {
  if (!profile || name === "full") return sources;
  const list = (k) => (Array.isArray(profile[k]) ? profile[k] : []);
  const over = new Set(personaOverlays.map((p) => PERSONA_RE.exec(norm(p))?.[2]).filter(Boolean));
  return [...sources, ...personaOverlays].map(norm).filter((s) => {
    let m = PERSONA_RE.exec(s);
    if (m) return list("agents").includes(m[2]) && (m[1] === "profiles" || !over.has(m[2]));
    m = SKILL_RE.exec(s);
    if (m) return list("skills").includes(m[1]);
    m = CONTEXT_RE.exec(s);
    if (m) return list("contexts").includes(m[1]);
    return true;
  });
}

/** The repo-relative file that replaces seed `rel` for this profile, or null (the stock source). */
export function profileSeedRel(profile, name, rel) {
  const s = profile?.seeds?.[norm(rel)];
  return typeof s === "string" ? `${profileDir(name)}/${s}` : null;
}

/**
 * What install() needs for a profile. `requested` undefined = the target's own config decides (an
 * update keeps the profile). → { name, profile (parsed or null), files (Set or null), missing }.
 */
export function profilePlan({ fsLike, sourceRoot, targetConfig, requested, candidates }) {
  const name =
    requested === undefined ? profileOf(targetConfig) : profileOf({ installProfile: requested });
  const profile = readProfile(fsLike, sourceRoot, name);
  if (!profile) return { name: "full", profile: null, files: null, missing: [] };
  const { files, missing } = profileFileSet(fsLike, sourceRoot, profile, candidates);
  return { name, profile, files, missing };
}

/**
 * The bytes a profile installs for `rel` instead of the stock source, or null. `.mcp.json` is
 * composed from mcp-base + the profile's mcp.json (`composeMcp` passed in: this module stays a leaf).
 */
export function profileSource(fsLike, sourceRoot, plan, rel, composeMcp) {
  if (!plan?.profile) return null;
  const read = (p) => String(fsLike.readFileSync(nodePath.join(sourceRoot, p), "utf8"));
  if (norm(rel) === ".mcp.json") {
    const composed = composeMcp(
      JSON.parse(read(".playdreams/mcp-base.json")),
      JSON.parse(read(`${profileDir(plan.name)}/mcp.json`)),
    );
    return `${JSON.stringify(composed, null, 2)}\n`;
  }
  const seed = profileSeedRel(plan.profile, plan.name, rel);
  return seed ? read(seed) : null;
}
