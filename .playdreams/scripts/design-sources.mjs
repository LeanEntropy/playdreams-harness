#!/usr/bin/env node
// design-sources — every source that defines a screen or feature, in one list, BEFORE anyone draws it.
// Insights I252/I254/I281: an art pass redrew a screen from one doc while a decided spec sat on an
// unmerged branch, a teardown said something else, and the shipped scene had its own HUD. This lists:
//   features   docs/features/* naming the query (file name or text)
//   gdd        docs/GDD.md sections whose heading names it
//   research   research / teardown / reference docs under docs/ naming it
//   scenes     shipped .tscn scenes under the game dir named for it, with their HUD node list
//   branches   unmerged branches changing matching paths; worktrees holding them or dirty copies
//   history    recent commits on ANY ref touching the matching paths
//   figma      figma.com references in files under ui/ naming it
// and FLAGS a decided spec whose screen section diverges from the teardown it cites (I284).
// A lookup, never a gate: it exits 0 whatever it finds.
//
// usage: node design-sources.mjs <screen|feature> [--root <dir>] [--json]
import "./lib/script-run.mjs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import {
  branchPaths,
  dirtyPaths,
  historyOf,
  isGitRepo,
  otherWorktrees,
  showAt,
  unmergedBranches,
} from "./design-sources-git.mjs";
import {
  citedDocs,
  divergence,
  figmaUrls,
  headings,
  hudNodes,
  isDecided,
  isResearchPath,
  nameMatches,
  queryRegex,
  sceneNodes,
  sectionFor,
} from "./design-sources-text.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { gameDirRel, readConfig } from "./game-dir.mjs";
import { EXIT } from "./verdict.mjs";

const SKIP = new Set([
  ".git",
  "node_modules",
  ".godot",
  ".import",
  ".claude",
  ".playdreams",
  "dist",
]);

// Repo-relative POSIX paths of files under `dir` accepted by `keep`.
function walk(root, dir, keep, out = []) {
  let entries;
  try {
    entries = readdirSync(join(root, dir), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = dir === "." ? e.name : posix.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) walk(root, rel, keep, out);
    } else if (keep(rel)) out.push(rel);
  }
  return out.sort();
}

const read = (root, rel) => {
  try {
    return readFileSync(join(root, rel), "utf8");
  } catch {
    return null;
  }
};

// A doc names the query when its file name does or its text does.
const docNames = (rel, text, q) => nameMatches(rel, q) || queryRegex(q).test(text ?? "");

function gitSources(root, q, re) {
  if (!isGitRepo(root)) return { branches: [], worktrees: [] };
  const touches = (ref, p) =>
    nameMatches(p, q) ||
    (p.startsWith("docs/") && p.endsWith(".md") && re.test(showAt(root, ref, p) ?? ""));
  const branches = unmergedBranches(root)
    .map((branch) => ({
      branch,
      paths: branchPaths(root, branch).filter((p) => touches(branch, p)),
    }))
    .filter((b) => b.paths.length);
  const touching = new Set(branches.map((b) => b.branch));
  const worktrees = otherWorktrees(root)
    .map((w) => ({
      ...w,
      dirty: dirtyPaths(w.path).filter(
        (p) => nameMatches(p, q) || (p.endsWith(".md") && re.test(read(w.path, p) ?? "")),
      ),
    }))
    .filter((w) => touching.has(w.branch) || w.dirty.length);
  return { branches, worktrees };
}

// Specs (feature docs + branch-only docs) whose screen section diverges from a teardown they cite.
function findDivergences(root, q, specs) {
  const out = [];
  for (const s of specs) {
    const mine = sectionFor(s.text, q);
    if (!mine) continue;
    for (const t of citedDocs(s.text, s.path).filter(isResearchPath)) {
      const text = (s.ref && showAt(root, s.ref, t)) || read(root, t);
      const theirs = text && sectionFor(text, q);
      if (!theirs) continue;
      const d = divergence(mine, theirs);
      if (d.onlyInSpec.length || d.onlyInTeardown.length)
        out.push({
          spec: s.path,
          ref: s.ref ?? null,
          decided: isDecided(s.text),
          teardown: t,
          ...d,
        });
    }
  }
  return out;
}

/** Collect every source for `q` in the project at `root`. Pure lookup; never writes. */
export function collectSources(root, q) {
  const re = queryRegex(q);
  const features = walk(root, "docs/features", (p) => p.endsWith(".md"))
    .map((path) => ({ path, text: read(root, path) }))
    .filter((d) => docNames(d.path, d.text, q));
  const gddText = read(root, "docs/GDD.md") ?? "";
  const gdd = headings(gddText)
    .filter((h) => re.test(h.heading))
    .map((h) => ({ path: "docs/GDD.md", heading: h.heading, line: h.line }));
  const research = walk(root, "docs", (p) => p.endsWith(".md") && isResearchPath(p))
    .map((path) => ({ path, text: read(root, path) }))
    .filter((d) => docNames(d.path, d.text, q))
    .map((d) => ({ path: d.path, section: sectionFor(d.text, q)?.heading ?? null }));
  const gameDir = gameDirRel(readConfig(root));
  const scenes = walk(root, gameDir, (p) => p.endsWith(".tscn") && nameMatches(p, q)).map(
    (path) => {
      const nodes = sceneNodes(read(root, path) ?? "");
      return {
        path,
        nodeCount: nodes.length,
        hudNodes: hudNodes(nodes),
        nodes: nodes.map((n) => n.path),
      };
    },
  );
  const uiDirs = [...new Set(["ui", posix.join(gameDir, "ui")])];
  const figma = uiDirs
    .flatMap((d) => walk(root, d, () => true))
    .map((path) => ({ path, text: read(root, path) ?? "" }))
    .filter((f) => figmaUrls(f.text).length && docNames(f.path, f.text, q))
    .map((f) => ({ path: f.path, urls: figmaUrls(f.text) }));
  const { branches, worktrees } = gitSources(root, q, re);
  const branchSpecs = branches.flatMap((b) =>
    b.paths
      .filter((p) => p.endsWith(".md") && !isResearchPath(p))
      .map((path) => ({ path, ref: b.branch, text: showAt(root, b.branch, path) ?? "" })),
  );
  const divergences = findDivergences(root, q, [...features, ...branchSpecs]);
  const paths = [
    ...features.map((f) => f.path),
    ...research.map((r) => r.path),
    ...scenes.map((s) => s.path),
    ...figma.map((f) => f.path),
    ...branches.flatMap((b) => b.paths),
  ];
  const history = isGitRepo(root) ? historyOf(root, [...new Set(paths)]) : [];
  return {
    query: q,
    root,
    features: features.map((f) => ({ path: f.path, decided: isDecided(f.text ?? "") })),
    gdd,
    research,
    scenes,
    branches,
    worktrees,
    history,
    figma,
    divergences,
  };
}

function render(r) {
  const out = [`[design-sources] "${r.query}" in ${r.root}`];
  const block = (title, rows) => {
    out.push(`${title}:`);
    out.push(...(rows.length ? rows.map((l) => `  ${l}`) : ["  (none)"]));
  };
  block(
    "feature docs",
    r.features.map((f) => `${f.path}${f.decided ? " [decided]" : ""}`),
  );
  block(
    "GDD sections",
    r.gdd.map((s) => `${s.path}:${s.line} ## ${s.heading}`),
  );
  block(
    "research / teardown",
    r.research.map((d) => `${d.path}${d.section ? ` -> ${d.section}` : ""}`),
  );
  block(
    "shipped scenes",
    r.scenes.map(
      (s) =>
        `${s.path} (${s.nodeCount} nodes) HUD: ${s.hudNodes.length ? s.hudNodes.join(", ") : "(no HUD node)"}`,
    ),
  );
  block(
    "unmerged branches",
    r.branches.map((b) => `${b.branch}: ${b.paths.join(", ")}`),
  );
  block(
    "other worktrees",
    r.worktrees.map(
      (w) =>
        `${w.path} [${w.branch || "detached"}]${w.dirty.length ? ` dirty: ${w.dirty.join(", ")}` : ""}`,
    ),
  );
  block(
    "history (all refs)",
    r.history.map((h) => `${h.sha}${h.refs ? ` (${h.refs})` : ""} ${h.subject}`),
  );
  block(
    "figma references",
    r.figma.map((f) => `${f.path}: ${f.urls.join(" ")}`),
  );
  block(
    "spec vs teardown",
    r.divergences.map(
      (d) =>
        `DIVERGES ${d.decided ? "[decided] " : ""}${d.ref ? `${d.ref}:` : ""}${d.spec} vs ${d.teardown}` +
        (d.onlyInSpec.length ? `\n    only in spec: ${d.onlyInSpec.join(" | ")}` : "") +
        (d.onlyInTeardown.length ? `\n    only in teardown: ${d.onlyInTeardown.join(" | ")}` : ""),
    ),
  );
  return out.join("\n");
}

export function main(argv) {
  const pos = [];
  let root = process.cwd();
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") json = true;
    else if (argv[i] === "--root") root = argv[++i];
    else pos.push(argv[i]);
  }
  const q = pos.join(" ").trim();
  if (!q || !root || !existsSync(root)) {
    console.error("usage: design-sources.mjs <screen|feature> [--root <dir>] [--json]");
    return EXIT.unverifiable;
  }
  const r = collectSources(resolve(root), q);
  console.log(json ? JSON.stringify(r, null, 2) : render(r));
  return EXIT.pass;
}

if (isEntrypoint(import.meta.url)) process.exitCode = main(process.argv.slice(2));
