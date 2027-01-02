// tool-install-stage — the staged tree for `tool-currency.mjs install`, built so that every tool
// classified as FOUND stays exactly the install that runs after activation:
//   copy      the active tree as it is on disk (manifest, lock AND node_modules) → trees/<id>/: a
//             found package keeps its contents, and a version that differs from the lock
//   prune     remove a tool's own package dir and its manifest/lock entries
//   add       each restored or new tool is installed ALONE in a scratch dir (--ignore-scripts),
//             checked against its pinned version + integrity, rebuilt there (its own lifecycle
//             scripts and nobody else's), then moved in with its dependency closure NESTED under
//             its own package dir — so it can never displace a dependency a found tool uses
// npm never reconciles the copied tree, so nothing found is reinstalled, reverted or rebuilt.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { activeTree, pkgDir } from "./local-pkg.mjs";
import { readJson, writeJson } from "./mcp-external.mjs";
import { rebaseSpec } from "./mcp-external-snapshot.mjs";
import { base, checkPinned, relOf, treeRel } from "./tool-tree.mjs";

const NPM_FLAGS = ["--ignore-scripts", "--no-audit", "--no-fund"];
const SKIP_TOP = new Set(["trees", "active.json", "resolved.json"]); // the base dir's own records
const tail = (r) =>
  String(r?.output ?? "")
    .trim()
    .split(/\r?\n/)
    .at(-1) ?? "";
const emptyLock = () => ({ lockfileVersion: 3, requires: true, packages: { "": {} } });

/** Copy the active tree as-is into trees/<id>/. → { prev, prevRel, tree }. */
export function copyActive(root, id, { fs = nodeFs } = {}) {
  const prev = activeTree(root, { fs });
  const tree = nodePath.join(base(root), treeRel(id));
  fs.rmSync(tree, { recursive: true, force: true });
  fs.mkdirSync(tree, { recursive: true });
  for (const e of fs.readdirSync(prev)) {
    if (prev === base(root) && SKIP_TOP.has(e)) continue;
    fs.cpSync(nodePath.join(prev, e), nodePath.join(tree, e), {
      recursive: true,
      verbatimSymlinks: true,
    });
  }
  const pjPath = nodePath.join(tree, "package.json");
  const pj = readJson(fs, pjPath) ?? { name: "playdreams-mcp-external", private: true };
  pj.dependencies = Object.fromEntries(
    Object.entries(pj.dependencies ?? {}).map(([p, s]) => [p, rebaseSpec(s, prev, tree)]),
  );
  writeJson(fs, pjPath, pj);
  return { prev, prevRel: relOf(root, prev), tree };
}

const lockPath = (tree) => nodePath.join(tree, "package-lock.json");

/** Remove `pkg` (its package dir, manifest entry and lock entries) from the staged tree. */
export function prunePkg(tree, pkg, { fs = nodeFs } = {}) {
  fs.rmSync(pkgDir(tree, pkg), { recursive: true, force: true });
  const pj = readJson(fs, nodePath.join(tree, "package.json")) ?? {};
  if (pj.dependencies) delete pj.dependencies[pkg];
  writeJson(fs, nodePath.join(tree, "package.json"), pj);
  const lock = readJson(fs, lockPath(tree));
  if (!lock?.packages) return;
  const key = `node_modules/${pkg}`;
  for (const k of Object.keys(lock.packages))
    if (k === key || k.startsWith(`${key}/`)) delete lock.packages[k];
  delete lock.packages[""]?.dependencies?.[pkg];
  writeJson(fs, lockPath(tree), lock);
}

// Package names directly under a node_modules dir (scoped names expanded), minus npm's own files.
function packagesIn(nm, fs) {
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(nm);
  } catch {
    return out;
  }
  for (const n of names) {
    if (n === ".bin" || n.startsWith(".")) continue;
    if (n.startsWith("@"))
      for (const s of fs.readdirSync(nodePath.join(nm, n))) out.push(`${n}/${s}`);
    else out.push(n);
  }
  return out;
}

/**
 * Install one tool alone in a scratch dir, verify, rebuild there, then move it (with its closure
 * nested under it) into `tree`. `item` = { pkg, bin, spec, want: {version, integrity}, lock? }
 * (`lock`: the recorded lockfile a restore keeps its transitive versions from).
 * → { ok:true } or { ok:false, reason } — on a version/integrity mismatch no package code ran.
 */
export function addPkg(tree, item, { npm, fs = nodeFs }) {
  const { pkg, bin, spec, want } = item;
  const work = `${tree}.work-${pkg.replace(/[^A-Za-z0-9._-]+/g, "_")}`;
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  try {
    writeJson(fs, nodePath.join(work, "package.json"), {
      name: "tool-install-work",
      private: true,
      dependencies: { ...(item.extra ?? {}), [pkg]: spec },
    });
    if (item.lock) writeJson(fs, lockPath(work), item.lock);
    const inst = npm(["install", ...NPM_FLAGS], { cwd: work });
    if (!inst?.ok) return { ok: false, reason: `npm install failed: ${tail(inst)}` };
    const pin = checkPinned(work, pkg, bin, want, { fs });
    if (!pin.ok) return { ok: false, reason: `${pin.reason} — no package code ran` };
    const rb = npm(["rebuild", "--no-audit", "--no-fund"], { cwd: work });
    if (!rb?.ok) return { ok: false, reason: `npm rebuild failed: ${tail(rb)}` };
    // Move in: the tool at the top, every other package of its closure under the tool's own dir.
    const nm = nodePath.join(work, "node_modules");
    const dest = pkgDir(tree, pkg);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(nodePath.dirname(dest), { recursive: true });
    fs.renameSync(pkgDir(work, pkg), dest);
    for (const dep of packagesIn(nm, fs)) {
      if (dep === pkg) continue;
      const to = nodePath.join(dest, "node_modules", ...dep.split("/"));
      if (fs.existsSync(to)) continue; // the tool's own nested copy wins
      fs.mkdirSync(nodePath.dirname(to), { recursive: true });
      fs.renameSync(nodePath.join(nm, ...dep.split("/")), to);
    }
    // Record it: the manifest entry and the lock entries, re-keyed to where they now live.
    const wl = readJson(fs, lockPath(work))?.packages ?? {};
    const lock = readJson(fs, lockPath(tree)) ?? emptyLock();
    lock.packages ??= { "": {} };
    for (const [k, v] of Object.entries(wl)) {
      if (k === "" || !k.startsWith("node_modules/")) continue;
      const key = k === `node_modules/${pkg}` ? k : `node_modules/${pkg}/${k}`;
      lock.packages[key] = v;
    }
    lock.packages[""] ??= {};
    const top = lock.packages[""];
    top.dependencies = { ...(top.dependencies ?? {}), [pkg]: spec };
    writeJson(fs, lockPath(tree), lock);
    const pj = readJson(fs, nodePath.join(tree, "package.json")) ?? {};
    pj.dependencies = { ...(pj.dependencies ?? {}), [pkg]: spec };
    writeJson(fs, nodePath.join(tree, "package.json"), pj);
    return { ok: true };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
