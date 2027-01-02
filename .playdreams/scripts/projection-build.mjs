// Makes the files Codex reads (.agents/skills, .codex/hooks.json, the block in AGENTS.md) from the
// sources under .playdreams/. What each source becomes: lib/codex-target.mjs. collectCanonicalSources
// and build take an injectable fsLike. Zero external dependencies.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { CodexTarget } from "./lib/codex-target.mjs";
import { markerFor } from "./lib/engine-manual.mjs";
import { filterTrackSources, readTrack } from "./lib/engine-track.mjs";
import { CODEX_SKILLS, codexPathFor } from "./lib/host.mjs";
import { readBaseRecord } from "./lib/install-base.mjs";
import { readToolInputs } from "./lib/persona-tools.mjs";
import { invalidProjectSkills, PROJECT_SKILLS_DIR } from "./lib/project-skills.mjs";
import { roleModelDefaults } from "./lib/roles-derive.mjs";
import { SIDECAR_SUFFIX } from "./lib/sidecar-write.mjs";
import { repoRoot } from "./paths.mjs";

export function prependMarker(content, canonicalRelPath) {
  // Match the content's EOL so the marker's line endings stay consistent with
  // the body. Critical on Windows (core.autocrlf=true): git rewrites the
  // working-tree files to CRLF on checkout, and an LF-only marker would then
  // never match a fresh build -> --check would report a spurious diff.
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const marker = markerFor(canonicalRelPath);
  // A skill is only found when its YAML frontmatter is the
  // VERY FIRST thing in the file (line 1 = "---"). If the content opens with a
  // frontmatter block, put the marker AFTER it (first body line) so the
  // frontmatter still parses; otherwise prepend.
  const fm = content.match(/^(---\r?\n[\s\S]*?\r?\n---\r?\n)([\s\S]*)$/);
  if (fm) return `${fm[1]}${marker}${eol}${eol}${fm[2]}`;
  return `${marker}${eol}${eol}${content}`;
}

// Given canonical rel paths, map each through the target's pathFor and throw if
// two map to the SAME projected path (e.g. a cross-engine skill and an
// engine-overlay skill of the same name). Returns [canonical, projected] pairs.
export function detectCollisions(canonicalRelPaths, pathFor = codexPathFor) {
  const seen = new Map(); // projected -> canonical (the first that claimed it)
  const pairs = [];
  for (const canonical of canonicalRelPaths) {
    const projected = pathFor(canonical);
    if (projected === null) continue;
    if (seen.has(projected)) {
      throw new Error(
        `projection collision: ${seen.get(projected)} and ${canonical} both map to ${projected}`,
      );
    }
    seen.set(projected, canonical);
    pairs.push([canonical, projected]);
  }
  return pairs;
}

/** The content hash install-into uses (BOM, CRLF and outer whitespace ignored). */
export const hashOf = (text) =>
  createHash("sha256")
    .update(String(text).replace(/^﻿/, "").replace(/\r\n/g, "\n").trim())
    .digest("hex");

// Leftover atomic-write temp files (see writeFileAtomic): a crash between write and rename can
// strand one, and it must not read as a stale generated file and block a turn.
const TMP_ARTIFACT_RE = /(^|\/)\.[^/]+\.tmp-[^/]+$/;
const PRUNE_ROOTS = [CODEX_SKILLS];

// A missing source alone says nothing about who owns a skill.
export function detectStale(
  existingRelPaths,
  expectedRelPaths,
  { isGenerated = () => false, roots = PRUNE_ROOTS } = {},
) {
  const norm = (p) => p.replaceAll("\\", "/");
  const expected = new Set(expectedRelPaths.map(norm));
  return existingRelPaths
    .map(norm)
    .filter((p) => roots.some((dir) => p.startsWith(`${dir}/`)))
    .filter((p) => !TMP_ARTIFACT_RE.test(p))
    .filter((p) => !expected.has(p) && isGenerated(p));
}

// A retained removeIfPresent path failed the installer's stock check. A marker in
// a customized retired agent must not give --prune a second chance to delete it.
function retiredPaths(fsLike, root) {
  const path = nodePath.join(root, ".playdreams/template-manifest.json");
  if (!fsLike.existsSync(path)) return () => false;
  const paths = JSON.parse(fsLike.readFileSync(path, "utf8")).managed?.removeIfPresent ?? [];
  return (rel) => paths.some((p) => rel === p || rel.startsWith(`${p}/`));
}

function staleProjections(fsLike, root, expected, target) {
  const files = readBaseRecord(root, { fsLike })?.files ?? {};
  const retired = retiredPaths(fsLike, root);
  const roots = target.pruneRoots;
  return detectStale(collectExisting(fsLike, root, roots), expected, {
    roots,
    isGenerated(rel) {
      if (retired(rel)) return false;
      let text;
      try {
        text = fsLike.readFileSync(nodePath.join(root, rel), "utf8");
      } catch {
        return false;
      }
      if (Object.hasOwn(files, rel)) return hashOf(text) === files[rel];
      return target.isGenerated(rel, text);
    },
  });
}

// --- fs layer (injectable fsLike for tests) ---------------------------------

// Recursively collect FILE rel paths under `dir` (relative to root). Skips a
// missing dir gracefully. `maxDepth` of 1 means files directly in `dir` only.
function walkFiles(fsLike, root, dir, maxDepth = Infinity) {
  const abs = nodePath.join(root, dir);
  if (!fsLike.existsSync(abs)) return [];
  const out = [];
  for (const name of fsLike.readdirSync(abs)) {
    const relPath = `${dir}/${name}`;
    const childAbs = nodePath.join(root, relPath);
    const st =
      /^\.agents\//.test(dir) && fsLike.lstatSync
        ? fsLike.lstatSync(childAbs)
        : fsLike.statSync(childAbs);
    if (st.isSymbolicLink?.()) continue;
    if (st.isDirectory()) {
      if (maxDepth > 1) out.push(...walkFiles(fsLike, root, relPath, maxDepth - 1));
    } else {
      out.push(relPath.replaceAll("\\", "/"));
    }
  }
  return out;
}

// Which engines' own skills and personas are made into skills. Returns null for
// "all engines" — the harness dev repo (the inHarnessRepo probe: a harness-dev
// dir present) must keep every engine's skills projected locally, and a project
// with no engine configured must never silently hide skills. A configured
// project projects only its own engine's overlay (plus the cross-engine layer).
// --all-engines on the CLI forces null.
export function resolveProjectionEngines(fsLike = nodeFs, root = ".", { allEngines = false } = {}) {
  if (allEngines) return null;
  if (fsLike.existsSync(nodePath.join(root, "harness-dev"))) return null;
  try {
    const cfg = JSON.parse(
      fsLike.readFileSync(nodePath.join(root, ".playdreams", "config.json"), "utf8"),
    );
    return cfg.engine ? [cfg.engine] : null;
  } catch {
    return null;
  }
}

// Walk the canonical tree and return canonical rel paths for everything the
// projection knows how to map: skills/** (files),
// personas/*/agent.md, engines/*/skills/**.
// `engines`: null/undefined projects every engine overlay; an array restricts
// the engines/ walk to those engines (the cross-engine layer always projects).
// A pending update sidecar (*.harness-new) is not a source: it waits for a merge.
export function collectCanonicalSources(fsLike = nodeFs, root = ".", { engines = null } = {}) {
  const sources = [];

  // .playdreams/skills/**  (recursive)
  sources.push(...walkFiles(fsLike, root, ".playdreams/skills"));

  // .playdreams/personas/*/agent.md
  const personasDir = ".playdreams/personas";
  if (fsLike.existsSync(nodePath.join(root, personasDir))) {
    for (const name of fsLike.readdirSync(nodePath.join(root, personasDir))) {
      const agent = `${personasDir}/${name}/agent.md`;
      if (fsLike.existsSync(nodePath.join(root, agent))) {
        sources.push(agent.replaceAll("\\", "/"));
      }
    }
  }

  // .playdreams/engines/*/skills/** — filtered when `engines` is set
  const enginesDir = ".playdreams/engines";
  if (fsLike.existsSync(nodePath.join(root, enginesDir))) {
    for (const engine of fsLike.readdirSync(nodePath.join(root, enginesDir))) {
      if (engines && !engines.includes(engine)) continue;
      sources.push(...walkFiles(fsLike, root, `${enginesDir}/${engine}/skills`));
      // A persona overlay (engines/<e>/personas/<name>/agent.md) projects only for a configured
      // engine — never in the all-engines harness repo, where it would collide with the shared one.
      if (engines)
        sources.push(
          ...walkFiles(fsLike, root, `${enginesDir}/${engine}/personas`, 2).filter((f) =>
            f.endsWith("/agent.md"),
          ),
        );
    }
  }

  // One configured engine with a track.json (web): only its listed skills and agents project.
  // The project's own skills join after the filter, so a track never hides one.
  const track = engines?.length === 1 ? readTrack(fsLike, root, engines[0]) : null;
  const kept = filterTrackSources(sources, track);
  const retired = retiredPaths(fsLike, root);
  return [
    ...kept.filter((p) => !retired(p)),
    ...walkFiles(fsLike, root, PROJECT_SKILLS_DIR),
  ].filter((p) => !p.endsWith(SIDECAR_SUFFIX));
}

// Collect candidates without following links out of the project.
export function collectExisting(fsLike = nodeFs, root = ".", roots = PRUNE_ROOTS) {
  const linked = (rel) => {
    const path = nodePath.join(root, rel);
    return fsLike.existsSync(path) && fsLike.lstatSync?.(path).isSymbolicLink();
  };
  if (linked(roots[0].split("/")[0])) return [];
  const out = [];
  for (const dir of roots) {
    if (!linked(dir)) out.push(...walkFiles(fsLike, root, dir));
  }
  return out;
}

// --- one build ---------------------------------------------------------------

const isPersonaRel = (rel) =>
  /^\.playdreams\/(engines\/[^/]+\/)?personas\/[^/]+\/agent\.md$/.test(rel.replaceAll("\\", "/"));

// The composer's context for one build: the tool-expansion inputs are read once, lazily (a build
// with only legacy personas never reads them; a corrupt file fails each role-layer persona alone).
function personaCtx(fsLike, root) {
  let inputs = null;
  const read = () => (inputs ??= readToolInputs({ fsLike, root }));
  return { fsLike, root, inputs: read, mark: prependMarker };
}

// Transform every source; a persona that fails to compose is NOT produced (its previous projection
// stays — plan 7.3 rule 5) and lands in `errors`. Any other failure throws, as before.
function transformAll({ fsLike, root, sources, target, models, errors }) {
  const ctx = personaCtx(fsLike, root);
  const out = [];
  for (const canonical of sources) {
    const projected = target.pathFor(canonical);
    if (projected === null) continue;
    const content = fsLike.readFileSync(nodePath.join(root, canonical), "utf8");
    try {
      out.push([canonical, projected, target.transform(content, canonical, models, ctx)]);
    } catch (e) {
      if (!isPersonaRel(canonical)) throw e;
      errors.push(`${projected}: ${e?.message ?? e}`);
    }
  }
  return out;
}

// Every [source, file, text] of one build. `notes` collects what the user must hear.
function allOutputs({ engines, notes, ...job }) {
  const { fsLike, root, target } = job;
  const sources = collectCanonicalSources(fsLike, root, { engines });
  sources.push(...target.sources(fsLike, root));
  detectCollisions(sources, target.pathFor); // throws on collision
  const outputs = transformAll({ ...job, sources });
  const extra = target.extras(fsLike, root);
  notes.push(...extra.notes);
  return target.keepUserSkills(fsLike, root, [...outputs, ...extra.outputs], notes);
}

// Write via a sibling temp file + rename, so a reader never samples a half-written projection.
// checkDrift() reads these files with readFileSync, and a reprojection overlapping turn-end could
// otherwise be caught mid-write and reported as a phantom `differs:` — a false Stop block.
// rename() is atomic within a directory on POSIX and replaces an existing target on Windows
// (Node maps it to MoveFileEx/MOVEFILE_REPLACE_EXISTING), so the temp file must be a SIBLING.
// Falls back to a direct write when the injected fs has no renameSync (test fakes) or when the
// rename is refused (a transient AV/indexer lock must not fail a build that used to succeed).
export function writeFileAtomic(fsLike, absPath, content) {
  if (typeof fsLike.renameSync !== "function") {
    fsLike.writeFileSync(absPath, content);
    return "direct";
  }
  const dir = nodePath.dirname(absPath);
  const tmp = nodePath.join(
    dir,
    `.${nodePath.basename(absPath)}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
  );
  fsLike.writeFileSync(tmp, content);
  try {
    fsLike.renameSync(tmp, absPath);
    return "atomic";
  } catch {
    try {
      fsLike.rmSync?.(tmp, { force: true });
    } catch {
      /* best effort */
    }
    fsLike.writeFileSync(absPath, content);
    return "direct";
  }
}

// --- config -----------------------------------------------------------------

// Every persona's model-role default, from the registry (`defaultModel`). config.json is
// SEED_IF_ABSENT — an existing install keeps its own models map — so a NEW persona role must carry
// its default in what ships alongside it, or the post-update projection-build throws `unknown role`
// on every existing project. Project config always wins.
export const ROLE_MODEL_DEFAULTS = roleModelDefaults();

// Read the `models` block from the canonical .playdreams/config.json (role ->
// model), merged over ROLE_MODEL_DEFAULTS so a new role resolves even when the
// project's SEED_IF_ABSENT config predates it. Project config always wins; build
// still fails loudly only if a persona needs a truly unknown role.
export function readModels(fsLike = nodeFs, root = ".") {
  const cfgPath = nodePath.join(root, ".playdreams", "config.json");
  if (!fsLike.existsSync(cfgPath)) return { ...ROLE_MODEL_DEFAULTS };
  const cfg = JSON.parse(fsLike.readFileSync(cfgPath, "utf8"));
  return { ...ROLE_MODEL_DEFAULTS, ...(cfg.models ?? {}) };
}

// --- build ------------------------------------------------------------------

// Collect canonical sources, detect collisions, transform each through the
// target, and write to its projected path (mkdir -p the parent). Never deletes
// anything (prune is opt-in via the CLI). Returns { written, stale } where
// `written` is [canonical, projected] pairs and `stale` is generated files with
// no canonical source (detectStale).
export function build({ fsLike = nodeFs, root = ".", models, target = CodexTarget, engines } = {}) {
  const resolvedModels = models ?? readModels(fsLike, root);
  const resolvedEngines = engines === undefined ? resolveProjectionEngines(fsLike, root) : engines;

  const written = [];
  const errors = [];
  const notes = [];
  const job = { fsLike, root, target, models: resolvedModels, errors };
  const outputs = allOutputs({ ...job, engines: resolvedEngines, notes });
  for (const [canonical, projected, out] of outputs) {
    const absOut = nodePath.join(root, projected);
    fsLike.mkdirSync(nodePath.dirname(absOut), { recursive: true });
    writeFileAtomic(fsLike, absOut, out);
    written.push([canonical, projected]);
  }

  // A persona that failed to compose keeps its previous projection: never stale.
  const failed = errors.map((e) => e.slice(0, e.indexOf(": ")));
  const expected = [...written.map(([, projected]) => projected), ...failed];
  const stale = staleProjections(fsLike, root, expected, target);

  return { written, stale, errors, notes };
}

// Like build() but writes nothing — returns a Map projected -> expected content.
// Used by --check to compare regenerated output against the files on disk
// (exported so the Stop-hook drift gate can run the check in-process).
export function buildInMemory({
  fsLike = nodeFs,
  root = ".",
  models,
  target = CodexTarget,
  engines,
  errors = [],
  notes = [],
} = {}) {
  const resolvedModels = models ?? readModels(fsLike, root);
  const resolvedEngines = engines === undefined ? resolveProjectionEngines(fsLike, root) : engines;
  const expected = new Map();
  const job = { fsLike, root, target, models: resolvedModels, errors };
  for (const [, projected, out] of allOutputs({ ...job, engines: resolvedEngines, notes }))
    expected.set(projected, out);
  // A persona that failed to compose is expected to keep its previous projection (rule 5): no
  // drift, no stale entry — the error itself is reported through `errors` (--check fails on it).
  for (const e of errors) {
    const projected = e.slice(0, e.indexOf(": "));
    const abs = nodePath.join(root, projected);
    if (fsLike.existsSync(abs)) expected.set(projected, fsLike.readFileSync(abs, "utf8"));
  }
  return expected;
}

// --- CLI --------------------------------------------------------------------

// A persona that failed to compose was not written (its last projection stays): say so, exit 1.
function reportComposeErrors(errors) {
  if (!errors?.length) return;
  console.error(
    `[projection] ${errors.length} persona(s) NOT projected (their last version stays):`,
  );
  for (const e of errors) console.error(`  ${e}`);
  process.exitCode = 1;
}

const reportNotes = (notes) => {
  for (const n of notes) console.warn(`[projection] NOTE: ${n}`);
};

function runBuild(root, engines) {
  const { written, stale, errors, notes } = build({ root, engines });
  console.log(`[projection] wrote ${written.length} file(s):`);
  for (const [, projected] of written) console.log(`  ${projected}`);
  reportComposeErrors(errors);
  reportNotes(notes);
  if (stale.length > 0) {
    console.warn(`[projection] WARNING: ${stale.length} stale file(s) (no canonical source):`);
    for (const p of stale) console.warn(`  ${p}`);
    console.warn("[projection] run with --prune to delete them.");
  }
}

// The --check comparison as a library call (the Stop-hook drift gate runs this
// in-process). Returns the diff lines; empty = in sync. Writes nothing. A persona that fails to
// compose is not drift (nothing reprojecting can fix); it lands in the optional `errors` array.
export function checkDrift(root, engines, errors = [], notes = []) {
  const target = CodexTarget;
  const expected = buildInMemory({ root, engines, errors, notes, target });
  // No skill, command or role at all: not a project of ours, so AGENTS.md and the hooks aren't missing.
  if (![...expected.keys()].some((p) => p.startsWith(target.folder))) expected.clear();
  const diffs = [];
  for (const [projected, content] of expected) {
    const abs = nodePath.join(root, projected);
    if (!nodeFs.existsSync(abs)) {
      diffs.push(`missing: ${projected}`);
      continue;
    }
    if (nodeFs.readFileSync(abs, "utf8") !== content) diffs.push(`differs: ${projected}`);
  }
  const stale = staleProjections(nodeFs, root, [...expected.keys()], target);
  for (const p of stale) diffs.push(`stale: ${p}`);
  diffs.push(...invalidProjectSkills(root));
  return diffs;
}

function runCheck(root, engines) {
  const errors = [];
  const notes = [];
  const diffs = checkDrift(root, engines, errors, notes);
  const { folder } = CodexTarget;
  reportNotes(notes);
  diffs.push(...errors.map((e) => `compose-error: ${e}`));
  if (diffs.length === 0) {
    console.log(`[projection] --check: ${folder} matches canonical (OK)`);
    process.exit(0);
  }
  console.error(`[projection] --check FAILED: ${folder} is out of sync. Run projection-build.`);
  for (const d of diffs) console.error(`  ${d}`);
  process.exit(1);
}

// Remove stale projected files, then each parent dir the removal left empty —
// walking up to, never including, .agents/skills. A path outside it (or with a `..` segment) gets no dir walk.
export function pruneStale({ fsLike = nodeFs, root, stale }) {
  const pruned = [];
  const removedDirs = [];
  for (const raw of stale) {
    const p = raw.replaceAll("\\", "/");
    fsLike.rmSync(nodePath.join(root, p), { force: true });
    pruned.push(p);
    const base = PRUNE_ROOTS.find((r) => p.startsWith(`${r}/`));
    if (!base || p.split("/").includes("..")) continue;
    let dir = nodePath.posix.dirname(p);
    while (dir.startsWith(`${base}/`)) {
      const abs = nodePath.join(root, dir);
      if (!fsLike.existsSync(abs) || fsLike.readdirSync(abs).length > 0) break;
      fsLike.rmdirSync(abs);
      removedDirs.push(dir);
      dir = nodePath.posix.dirname(dir);
    }
  }
  return { pruned, removedDirs };
}

// The pass the updater and installer spawn (--prune): build, delete stale projections.
export function prune(root, engines) {
  const { written, stale, errors, notes } = build({ root, engines });
  console.log(`[projection] wrote ${written.length} file(s).`);
  reportComposeErrors(errors);
  reportNotes(notes);
  if (stale.length === 0) {
    console.log("[projection] --prune: no stale files.");
    return;
  }
  const { pruned, removedDirs } = pruneStale({ fsLike: nodeFs, root, stale });
  for (const p of pruned) console.log(`[projection] pruned ${p}`);
  for (const d of removedDirs) console.log(`[projection] removed empty dir ${d}`);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const root = repoRoot(import.meta.url);
  // --all-engines: project every engine overlay regardless of config.json.engine
  // (the harness dev repo does this automatically via the inHarnessRepo probe).
  // undefined = auto-resolve from config; null = all.
  const engines = process.argv.includes("--all-engines") ? null : undefined;
  if (process.argv.includes("--check")) runCheck(root, engines);
  else if (process.argv.includes("--prune")) prune(root, engines);
  else runBuild(root, engines);
}
