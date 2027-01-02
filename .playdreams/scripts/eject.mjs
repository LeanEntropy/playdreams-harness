#!/usr/bin/env node
// Eject the harness after copying and verifying project data outside the project.
// Usage: node .playdreams/scripts/eject.mjs [--dry-run | --apply] [--backup <dir>] [--no-git-check] [root]
// Preview by default. --apply requires a clean Git tree unless the user opts out.
// Git cannot recover ignored files. Keep the private backup of state and custom files.
import "./lib/script-run.mjs";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { HARNESS_GITIGNORE_MARKER, SIGNING_CREDENTIAL_RULES } from "./install-into.mjs";
import { backup, outsideBackup } from "./lib/eject-backup.mjs";
import { codexLines, codexPieces, removeEmptyFolders } from "./lib/eject-codex.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { hashManaged } from "./lib/managed-hash.mjs";

// These trees mix shipped files with project data, including ignored files.
export const ALWAYS_REMOVE = [".playdreams", "_bmad"];
// Seed files that MAY carry user edits — removed only if still stock.
export const SEED_FILES = [".env.example", ".env.publisher.example"];

// Plan the eject. `present(rel)` -> bool; `isStock(rel)` -> bool (true = an
// unmodified shipped seed, safe to delete). Pure + unit-tested.
export function planEject({ present, isStock }) {
  const remove = ALWAYS_REMOVE.filter((rel) => rel !== ".playdreams" && present(rel));
  const preserveCustomized = [];
  for (const f of SEED_FILES) {
    if (!present(f)) continue;
    if (isStock(f)) remove.push(f);
    else preserveCustomized.push(f);
  }
  // Keep the installed CLI and stock metadata available until the last deletion.
  if (present(".playdreams")) remove.push(".playdreams");
  return { remove, preserveCustomized, stripGitignore: present(".gitignore") };
}

// Never follow a link while inventorying, classifying or rewriting project files.
function inspect(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile() && !stat.isDirectory()) {
    throw new Error(`Move the link or special file outside the project before ejecting: ${file}`);
  }
  return stat;
}

function metadata(root, name) {
  const file = path.join(root, ".playdreams", name);
  if (!inspect(file)?.isFile()) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) ?? {};
  } catch {
    return {}; // Unknown provenance means keep the seed or back up the file.
  }
}

function stockMatcher(root, hashes) {
  return (rel) => {
    const known = hashes[rel];
    if (!Array.isArray(known) || !known.length) return false;
    const file = path.join(root, rel);
    return inspect(file)?.isFile() && known.includes(hashManaged(rel, fs.readFileSync(file)));
  };
}

function listedPaths(root, hashes) {
  const managed = metadata(root, "template-manifest.json").managed;
  const listed = new Set(Array.isArray(managed?.files) ? managed.files : []);
  // Only paths with a known stock hash could be exempt under a managed directory.
  for (const dir of Array.isArray(managed?.directories) ? managed.directories : []) {
    const prefix = `${String(dir).replace(/\/+$/, "")}/`;
    for (const rel of Object.keys(hashes)) if (rel.startsWith(prefix)) listed.add(rel);
  }
  return listed;
}

export function inventoryUserFiles(root, { isStock, manifestPaths } = {}) {
  inspect(path.join(root, ".playdreams"));
  const hashes = isStock && manifestPaths ? {} : metadata(root, "stock-hashes.json");
  const stock = isStock ?? stockMatcher(root, hashes);
  const listed = new Set(manifestPaths ?? listedPaths(root, hashes));
  const files = [];
  function visit(rel) {
    const file = path.join(root, rel);
    const stat = inspect(file);
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file)) visit(`${rel}/${name}`);
    } else if (!listed.has(rel) || !stock(rel)) {
      files.push(rel);
    }
  }
  for (const rel of ALWAYS_REMOVE) visit(rel);
  return files.sort();
}

function gitStatusFor(root) {
  return execFileSync("git", ["status", "--porcelain"], {
    cwd: root,
    encoding: "utf8",
    stdio: "pipe",
  });
}

function requireCleanTree(root, gitStatus) {
  let dirty;
  try {
    dirty = gitStatus(root).trim().length > 0;
  } catch (error) {
    throw new Error(
      `Git status failed. Fix Git or choose --no-git-check for a non-repository. ${error.message}`,
    );
  }
  if (dirty) {
    throw new Error(
      "Working tree is not clean. Commit or stash first. Only the user may opt out with --no-git-check.",
    );
  }
}

function remainingIgnores(file) {
  const existing = fs.readFileSync(file, "utf8");
  if (!existing.includes(HARNESS_GITIGNORE_MARKER)) return null;
  // Keep project, engine and build rules even when the installer supplied them.
  // Reassert the secret rules at the end, including on older installs.
  const rules = [".env", ".env.*", "!.env.example", "!.env.*.example", ...SIGNING_CREDENTIAL_RULES];
  const harness = new Set(["node_modules/", "*.harness-new", ...rules]);
  const removedRoot = /^(?:\*\/)?(?:\*\*\/|\/)?(?:\.playdreams|_bmad)(?:\/|$)/;
  let inBlock = false;
  const kept = existing.split(/\r?\n/).filter((line) => {
    if (line.trim() === HARNESS_GITIGNORE_MARKER) {
      inBlock = true;
      return false;
    }
    if (!line.trim()) inBlock = false;
    return !inBlock || (!harness.has(line) && !removedRoot.test(line));
  });
  return [...kept, ...rules, ""].join("\n");
}

// Never truncate a file of the user's if the disk fills during eject.
function replaceText(file, text) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { flag: "wx", mode: fs.statSync(file).mode });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function eject({
  root = ".",
  apply = false,
  backupRoot,
  gitStatus = gitStatusFor,
  copyFile,
  remove = fs.rmSync,
  now = () => new Date(),
  noGitCheck = false,
} = {}) {
  if (apply && !noGitCheck) requireCleanTree(root, gitStatus);
  root = path.resolve(root);
  const stamp = new Date(now()).toISOString().replaceAll(":", "-");
  const destination = backupRoot ?? `${root}.playdreams-eject-${stamp}`;
  const present = (rel) => Boolean(inspect(path.join(root, rel)));
  let dir;
  try {
    dir = outsideBackup(root, destination);
  } catch (error) {
    throw new Error(
      `${error.message}. Choose an empty directory outside the project and all Git work trees with --backup <dir>.`,
    );
  }
  const { edits, notes } = codexPieces(root);
  const edited = edits.map((e) => e.rel);
  const inventory = [...inventoryUserFiles(root), ...edited].sort();
  const hashes = metadata(root, "stock-hashes.json");
  const likelyYours = inventory.filter(
    (rel) =>
      !hashes[rel]?.length &&
      !edits.some((e) => e.rel === rel && e.text === null) &&
      !rel.startsWith("_bmad/"),
  );
  const isStock = stockMatcher(root, metadata(root, "seed-hashes.json"));
  const plan = planEject({ present, isStock });
  const result = { ...plan, edits, notes, backupRoot: dir, inventory, likelyYours, applied: apply };
  if (!apply) return result;

  const giPath = path.join(root, ".gitignore");
  const ignores = plan.stripGitignore ? remainingIgnores(giPath) : null;
  try {
    const stockSeeds = plan.remove.filter((rel) => SEED_FILES.includes(rel));
    backup({
      root,
      dir,
      inventory,
      copyFile,
      sourcesUnchanged: () =>
        isDeepStrictEqual([...inventoryUserFiles(root), ...edited].sort(), inventory) &&
        isDeepStrictEqual(codexPieces(root).edits, edits) &&
        stockSeeds.every(isStock),
    });
  } catch (error) {
    throw new Error(
      `Backup failed at ${dir}. Nothing deleted. Retry with --backup <dir>. ${error.message}`,
    );
  }
  // Our part of the shared files first, then what is ours alone.
  const steps = [...edits, ...plan.remove.map((rel) => ({ rel, text: null }))];
  for (const [index, { rel, text }] of steps.entries()) {
    const file = path.join(root, rel);
    try {
      if (text !== null) replaceText(file, text);
      else {
        remove(file, { recursive: true, force: true });
        if (edited.includes(rel)) removeEmptyFolders(root, rel);
      }
    } catch (error) {
      throw new Error(
        `Removal stopped at ${file}. ${error.message}\nVerified backup: ${dir}\n` +
          `Remaining paths: ${steps
            .slice(index)
            .map((s) => s.rel)
            .join(", ")}\n` +
          "Keep this backup. Resolve the error and review the changes before retrying. " +
          "A retry creates a new backup. Use a fresh --backup <dir> and, if needed, --no-git-check.",
      );
    }
  }
  // Keep state ignored until even the last deletion succeeds. At this point
  // the installed CLI is gone, so a rewrite failure needs different guidance.
  if (ignores !== null) {
    try {
      replaceText(giPath, ignores);
    } catch (error) {
      throw new Error(
        `Harness removed. Verified backup: ${dir}\nCould not update ${giPath}. ${error.message}\n` +
          "Remove obsolete harness rules manually. Keep engine, build and secret ignores.",
      );
    }
  }
  return result;
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      apply: { type: "boolean" },
      "dry-run": { type: "boolean" },
      "no-git-check": { type: "boolean" },
      backup: { type: "string" },
    },
  });
  if (positionals.length > 1 || (values.apply && values["dry-run"])) {
    throw new Error("Choose one project and either --dry-run or --apply.");
  }
  const root = path.resolve(positionals[0] ?? ".");
  const result = eject({
    root,
    apply: values.apply,
    backupRoot: values.backup,
    noGitCheck: values["no-git-check"],
  });
  console.log(
    `[eject] ${result.applied ? "Removed" : "DRY RUN — remove"} the harness from ${root}`,
  );
  console.log(`  ${result.applied ? "Verified backup" : "Planned backup"}: ${result.backupRoot}`);
  console.log("  Likely yours:");
  for (const rel of result.likelyYours) console.log(`    - ${rel}`);
  const other = result.inventory.length - result.likelyYours.length;
  if (other) console.log(`  Plus ${other} other file${other === 1 ? "" : "s"} in the backup.`);
  console.log(`  ${result.applied ? "Deleted" : "Will delete"}: ${result.remove.join(", ")}`);
  for (const line of codexLines(result)) console.log(line);
  if (result.stripGitignore)
    console.log("  Remove harness .gitignore rules and keep engine, build and secret ignores.");
  if (result.preserveCustomized.length)
    console.log("  Kept edited seeds:", result.preserveCustomized.join(", "));
  console.log("  Keep the game, docs/, MEMORY.md, README.md, .env and .git.");
  console.log("  Git cannot recover ignored files. Keep the backup private.");
  console.log(
    result.applied
      ? "[eject] Review the diff before committing."
      : "[eject] No changes made. Use --apply with a clean Git tree or --no-git-check outside Git.",
  );
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  try {
    main();
  } catch (error) {
    console.error(`[eject] ${error.message}`);
    process.exitCode = 1;
  }
}
