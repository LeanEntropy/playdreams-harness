// tool-tree — the staged-tree mechanics shared by the npm and Unity update classes: copy the active
// mcp-external tree into trees/<txn>/, install exactly one pinned spec there, check the version and
// the lock integrity against the plan, check a CLI's surface, swap active.json atomically, and prune
// old trees (last two kept, plus any a launch record or an unfinished journal still names).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { appendEvent } from "../telemetry.mjs";
import { spawnSync } from "./env-child.mjs";
import { activeTree, EXTERNAL_DIR, lockIntegrity, resolve } from "./local-pkg.mjs";
import { readJson, runNpm, writeJson } from "./mcp-external.mjs";
import { rebaseSpec } from "./mcp-external-snapshot.mjs";
import { listTxns } from "./tool-txn.mjs";
import { escapesDir } from "./win-cmd.mjs";

export const base = (root) => nodePath.resolve(root, EXTERNAL_DIR);
export const activePath = (root) => nodePath.join(base(root), "active.json");
export const relOf = (root, abs) => nodePath.relative(base(root), abs).replaceAll("\\", "/") || ".";
export const treeRel = (id) => `trees/${id}`;
export const inside = (dir, p) => !escapesDir(nodePath.relative(dir, p));

/** Report a named capability failure (no paths). Never throws. */
export function capabilityFailure(root, { tool, version, capability, os = process.platform }) {
  try {
    appendEvent("tool-capability-failure", { tool, version, capability, os }, { root });
  } catch {
    /* advisory */
  }
}

/** Copy the active tree's manifest + lock into a fresh staged tree. Returns { prev, prevRel, tree }. */
export function stageTree(root, id, { fs = nodeFs } = {}) {
  const prev = activeTree(root, { fs });
  const tree = nodePath.join(base(root), treeRel(id));
  fs.rmSync(tree, { recursive: true, force: true });
  fs.mkdirSync(tree, { recursive: true });
  const pj = readJson(fs, nodePath.join(prev, "package.json"));
  if (!pj) throw new Error(`no package.json in the active tree ${relOf(root, prev)}`);
  for (const k of ["dependencies", "devDependencies"])
    for (const [p, s] of Object.entries(pj[k] ?? {})) pj[k][p] = rebaseSpec(s, prev, tree);
  writeJson(fs, nodePath.join(tree, "package.json"), pj);
  const lock = nodePath.join(prev, "package-lock.json");
  if (fs.existsSync(lock)) fs.copyFileSync(lock, nodePath.join(tree, "package-lock.json"));
  return { prev, prevRel: relOf(root, prev), tree };
}

/**
 * npm install of exactly one pinned spec into `cwd` with `--ignore-scripts`: NO package code runs
 * before the integrity check (installVerified). The lock records the registry version + integrity.
 */
export function installExact(cwd, spec, { npm = runNpm } = {}) {
  return npm(
    ["install", ...[spec].flat(), "--save-exact", "--no-audit", "--no-fund", "--ignore-scripts"],
    {
      cwd,
    },
  );
}

const tail = (r) =>
  String(r?.output ?? "")
    .trim()
    .split(/\r?\n/)
    .at(-1) ?? "";

/**
 * Install `spec` without lifecycle scripts, verify the installed version and the lock's integrity
 * against the plan, and only then run the lifecycle scripts (`npm rebuild`, the scripts a normal
 * install would have run). { ok, hit } or { ok:false, failedCheck, reason } — on a mismatch no
 * package code has run.
 */
export function installVerified(cwd, spec, pkg, bin, want, { npm = runNpm, fs = nodeFs } = {}) {
  const r = installExact(cwd, spec, { npm });
  if (!r?.ok)
    return { ok: false, failedCheck: "install", reason: `npm install failed: ${tail(r)}` };
  const pin = checkPinned(cwd, pkg, bin, want, { fs });
  if (!pin.ok) return pin;
  const rb = npm(["rebuild", "--no-audit", "--no-fund"], { cwd });
  if (!rb?.ok)
    return { ok: false, failedCheck: "install-scripts", reason: `npm rebuild failed: ${tail(rb)}` };
  return pin;
}

/** The pinned package in `tree`: version and lock integrity must both equal the plan's. */
export function checkPinned(tree, pkg, bin, want, { fs = nodeFs } = {}) {
  const hit = resolve(pkg, bin, { tree, fs });
  if (!hit)
    return { ok: false, failedCheck: "install", reason: `${pkg} is not in the staged tree` };
  if (hit.version !== want.version)
    return {
      ok: false,
      failedCheck: "version",
      reason: `${pkg} ${hit.version} installed, ${want.version} planned`,
    };
  const got = lockIntegrity(tree, pkg, { fs });
  if (!want.integrity || got !== want.integrity)
    return {
      ok: false,
      failedCheck: "integrity",
      reason: `integrity mismatch for ${pkg}@${want.version}: lock ${got ?? "none"}, plan ${want.integrity ?? "none"}`,
    };
  return { ok: true, hit };
}

/** The CLI surface: `--version` prints the version; `--help` names every command the harness uses. */
export function cliSurface(entry, tool, version, { run = spawnSync } = {}) {
  const out = (args) => {
    const r = run(process.execPath, [entry, ...args], {
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    });
    return `${r.stdout ?? ""}${r.stderr ?? ""}`;
  };
  if (!out(["--version"]).includes(version))
    return {
      ok: false,
      failedCheck: "cli:version",
      reason: `${tool.name} --version does not print ${version}`,
    };
  const help = out(["--help"]);
  const missing = (tool.surface?.cliCommands ?? []).filter((c) => !help.includes(c));
  if (missing.length)
    return {
      ok: false,
      failedCheck: "cli:surface",
      reason: `${tool.name} --help no longer lists ${missing.join(", ")}`,
    };
  return { ok: true };
}

export const discard = (fs, tree) => {
  try {
    fs.rmSync(tree, { recursive: true, force: true });
  } catch {
    /* a leftover staged tree is inert */
  }
};

/** Point active.json at `rel` atomically. */
export function activate(root, rel, extra = {}, { fs = nodeFs } = {}) {
  writeJson(fs, activePath(root), { schema: 1, tree: rel, ...extra, at: new Date().toISOString() });
}

/** Keep the current and previous trees, and any a launch record or open journal still names. */
export function pruneTrees(root, keep, { fs = nodeFs } = {}) {
  const dir = nodePath.join(base(root), "trees");
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const launches = nodePath.join(root, ".playdreams/var/tool-currency/launches");
  let recs = [];
  try {
    recs = fs.readdirSync(launches).map((n) => readJson(fs, nodePath.join(launches, n)));
  } catch {
    /* none */
  }
  const open = new Set(
    listTxns(root, { fs })
      .filter((t) => !t.outcome)
      .map((t) => t.id),
  );
  const removed = [];
  for (const n of names) {
    const abs = nodePath.join(dir, n);
    if (keep.includes(`trees/${n}`) || open.has(n)) continue;
    if (recs.some((r) => typeof r?.tree === "string" && inside(abs, r.tree))) continue;
    try {
      fs.rmSync(abs, { recursive: true, force: true });
      removed.push(`trees/${n}`);
    } catch {
      /* in use (Windows): kept, tried again next update */
    }
  }
  return removed;
}
