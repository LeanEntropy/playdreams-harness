// The copy of a project on which an update is tried before anything in the project changes
// (lib/update-flow.mjs). It lies under .playdreams/var/tmp, is a Git repository of its own that only
// reads the project's objects, and holds what the updater reads: the harness's folders, the files at
// the root, and the game's text files. Not in it: art and builds, caches, node_modules, and every .env
// or key file. compareCandidate then says what the update changed; only that is written back.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { removeTrial } from "../../hooks/update-recover.mjs";
import { execFileSync } from "./env-child.mjs";
import { makeProjectTempDir } from "./project-tmp.mjs";

const PREFIX = `pd-update-try-${process.pid}-`; // hooks/update-recover.mjs sweep() reads it
const MAX_BYTES = 5 * 1024 * 1024;
const NEVER = new Set([
  ".git",
  "node_modules",
  ".godot",
  ".import",
  ".worktrees",
  "Library",
  "Temp",
]);
// Caches, scratch and logs: written while an update runs, and no part of it.
const SCRATCH =
  /^(?:\.playdreams\/var\/(?:tmp|cache|tracking)|\.claude\/worktrees|\.playdreams\/mcp-(?:servers|external)\/.*\/node_modules)(?:\/|$)/;
const LOCKS = /^\.playdreams\/var\/tool-currency\/update\.lock/;
const WHOLE = /^(?:\.[^/]+|_bmad|docs)\//; // folders copied with every file type
const TEXT = /\.(?:gd|godot|cfg|cs|json|md|mjs|js|ts|html|css|txt|ya?ml|toml)$/i;
const SECRET =
  /(?:^|\/)(?:\.env(?:\..*)?|google-services\.json|[^/]*(?:service[-_]?account|credential)[^/]*\.json|[^/]+\.(?:keystore|jks|p8|p12|pfx|pem|key|mobileprovision))$/i;
const EXAMPLE = /\.(?:example|sample|template)$/i;

const slash = (p) => String(p).replaceAll("\\", "/");
export const isSecretPath = (rel) => SECRET.test(rel) && !EXAMPLE.test(rel);
export const isScratchPath = (rel) => SCRATCH.test(rel) || LOCKS.test(rel);
const sha = (data) => createHash("sha256").update(data).digest("hex");

/** The hash of a file's bytes, null when there is no file, "dir" for a folder. */
export function stateOf(root, rel) {
  try {
    const p = nodePath.join(root, rel);
    return nodeFs.lstatSync(p).isDirectory() ? "dir" : sha(nodeFs.readFileSync(p));
  } catch (e) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null;
    throw e;
  }
}

function walk(root, visit) {
  const go = (rel) => {
    for (const e of nodeFs.readdirSync(nodePath.join(root, rel), { withFileTypes: true })) {
      if (NEVER.has(e.name) || e.isSymbolicLink()) continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (isScratchPath(child)) continue;
      if (e.isDirectory()) go(child);
      else if (e.isFile()) visit(child);
    }
  };
  go("");
}

function cloneGit(root, dir) {
  const git = (args, cwd) =>
    execFileSync("git", ["-c", "core.longpaths=true", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  let top;
  try {
    top = git(["rev-parse", "--show-prefix"], root).trim();
  } catch {
    return false; // no Git here: the copy has none either
  }
  if (top !== "") return false; // a folder inside another repository: that history is not its own
  git(["clone", "-q", "--shared", "--no-checkout", slash(root), slash(dir)], root);
  git(["config", "core.longpaths", "true"], dir);
  try {
    git(["read-tree", "HEAD"], dir);
  } catch {
    /* no commit yet */
  }
  return true;
}

/** -> { dir, files: Map(rel -> { hash, mtimeMs, size }), skipped: Set(rel), remove() } */
export function makeCandidate(root) {
  const dir = makeProjectTempDir(PREFIX, { root });
  const scripts = ".playdreams/scripts/node_modules";
  const link = nodePath.join(dir, scripts);
  const remove = () => removeTrial(dir);
  try {
    cloneGit(root, dir);
    const files = new Map();
    const skipped = new Set();
    const made = new Set();
    walk(root, (rel) => {
      const from = nodePath.join(root, rel);
      const wanted = !rel.includes("/") || WHOLE.test(rel) || TEXT.test(rel);
      if (!wanted || isSecretPath(rel) || nodeFs.statSync(from).size > MAX_BYTES) {
        skipped.add(rel);
        return;
      }
      const data = nodeFs.readFileSync(from);
      const to = nodePath.join(dir, rel);
      const parent = nodePath.dirname(to);
      if (!made.has(parent)) {
        nodeFs.mkdirSync(parent, { recursive: true });
        made.add(parent);
      }
      nodeFs.writeFileSync(to, data);
      const { mtimeMs, size } = nodeFs.statSync(to);
      files.set(rel, { hash: sha(data), mtimeMs, size });
    });
    // The packages the scripts load. Only read: no step of the trial runs npm in here.
    if (nodeFs.existsSync(nodePath.join(root, scripts)))
      nodeFs.symlinkSync(nodePath.join(root, scripts), link, "junction");
    return { dir, files, skipped, remove };
  } catch (e) {
    remove();
    throw e;
  }
}

/**
 * Runs `use` (tests of the harness) in the copy and takes back whatever they left there, so that nothing a
 * test writes ever reaches the project.
 */
export async function withoutTraces(copy, root, use) {
  const was = new Map(compareCandidate(copy).map((c) => [c.path, c.after]));
  const at = (rel) => nodePath.join(copy.dir, rel);
  const saved = new Map(
    [...was].filter(([, h]) => h).map(([rel]) => [rel, nodeFs.readFileSync(at(rel))]),
  );
  try {
    return await use();
  } finally {
    const now = new Map(compareCandidate(copy).map((c) => [c.path, c.after]));
    for (const rel of new Set([...was.keys(), ...now.keys()])) {
      if (was.has(rel) === now.has(rel) && was.get(rel) === now.get(rel)) continue;
      const data = was.has(rel)
        ? saved.get(rel)
        : copy.files.has(rel) && nodeFs.readFileSync(nodePath.join(root, rel));
      if (!data) nodeFs.rmSync(at(rel), { force: true });
      else {
        nodeFs.mkdirSync(nodePath.dirname(at(rel)), { recursive: true });
        nodeFs.writeFileSync(at(rel), data);
      }
    }
  }
}

/**
 * What changed in the copy: [{ path, before, after }], hashes, null = no such file. A file the copy
 * left out on purpose (`skipped`) is never among them.
 */
export function compareCandidate({ dir, files, skipped }) {
  const changes = [];
  const seen = new Set();
  walk(dir, (rel) => {
    if (skipped.has(rel) || isSecretPath(rel)) return;
    seen.add(rel);
    const was = files.get(rel);
    const { mtimeMs, size } = nodeFs.statSync(nodePath.join(dir, rel));
    if (was && was.mtimeMs === mtimeMs && was.size === size) return;
    const after = stateOf(dir, rel);
    if (after !== was?.hash) changes.push({ path: rel, before: was?.hash ?? null, after });
  });
  for (const [rel, was] of files)
    if (!seen.has(rel)) changes.push({ path: rel, before: was.hash, after: null });
  return changes.sort((a, b) => (a.path < b.path ? -1 : 1));
}
