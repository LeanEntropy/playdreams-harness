// plan-lint-cli — the CLI half of plan-lint.mjs (git tracked-files, Biome block lint, argv), split
// out for the 300-line cap. plan-lint.mjs's entry guard delegates here; the pure verdict stays there
// and is imported back for the run.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { designProvenanceVerdict } from "./design-provenance.mjs";
import { readScopeState } from "./game-dir.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { videoReadDir } from "./paths.mjs";
import { planLintVerdict } from "./plan-lint.mjs";
import { cliFlagsFromRepo } from "./plan-lint-flags.mjs";
import { isReferenceProject } from "./scope-state-reference.mjs";
import { EXIT } from "./verdict.mjs";
import { checkPlanVerdict, readIdsDeclared } from "./video-read-check-plan.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const EXT_FOR_LANG = { ts: ".ts", typescript: ".ts", tsx: ".tsx", jsx: ".jsx" };

// No git binary, or cwd outside any repository.
export function isNoGit(e) {
  if (e?.code === "ENOENT") return true;
  return /not a git repository/i.test(`${e?.stderr ?? ""}${e?.message ?? ""}`);
}

// Returns the tracked list, or null when there is no git — the tracked-file check is then
// unverifiable, never "nothing tracked = pass".
export function gitTrackedFiles(cwd = REPO_ROOT, run = execFileSync) {
  // execFileSync, not a shell pipe: a piped count/list through the agent shell can be silently
  // truncated, and a truncated tracked list turns this check into a false pass.
  let out;
  try {
    out = run("git", ["ls-files"], {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    // Anything else (maxBuffer overflow, corrupt index) still throws: a partial list is a false pass.
    if (isNoGit(e)) return null;
    throw e;
  }
  return out.split(/\r?\n/).filter(Boolean);
}

// The stderr lines naming each check that was skipped, so an unverifiable verdict says why.
export function cliNotices(verdict) {
  const lines = [];
  if (verdict.lint === "unavailable")
    lines.push(
      "SKIPPED embedded-code lint: Biome not found (searched node_modules up from the repo root) — verdict unverifiable",
    );
  if (verdict.tracked === "unavailable")
    lines.push("SKIPPED tracked-file check: no git repository — verdict unverifiable");
  return lines;
}

// Biome's JS entry, found by walking up from `start` — a git worktree under .claude/worktrees/ has
// no node_modules of its own, so a lookup pinned to the repo root silently found nothing (I094).
export function findBiome(start = REPO_ROOT) {
  let dir = path.resolve(start);
  for (;;) {
    const bin = path.join(dir, "node_modules", "@biomejs", "biome", "bin", "biome");
    if (existsSync(bin)) return bin;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

// Biome only lints paths inside its own `files.includes`, so the blocks are written under
// .playdreams/scripts/ (dot-prefixed, unique, removed in a finally — other agents share this tree).
// Returns { available: true, diagnostics } — or { available: false } when Biome is absent or its
// output does not parse, so the verdict reports `unverifiable` instead of a silent ok.
export function lintBlocksWithBiome(blocks, cwd = REPO_ROOT, biome = findBiome(cwd)) {
  if (!biome || !existsSync(biome)) return { available: false };
  const dir = mkdtempSync(path.join(cwd, ".playdreams", "scripts", ".plan-lint-"));
  try {
    const byFile = new Map();
    blocks.forEach((b, i) => {
      const file = `block-${i}${EXT_FOR_LANG[b.lang] ?? ".mjs"}`;
      byFile.set(file, b.line);
      writeFileSync(path.join(dir, file), `${b.code}\n`, "utf8");
    });
    let stdout = "";
    try {
      stdout = execFileSync("node", [biome, "lint", "--reporter=json", dir], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: 32 * 1024 * 1024,
      });
    } catch (err) {
      stdout = err.stdout ?? ""; // biome exits 1 when it has diagnostics
    }
    let parsed;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      return { available: false };
    }
    if (!parsed || !Array.isArray(parsed.diagnostics)) return { available: false };
    const diagnostics = parsed.diagnostics.map((d) => {
      const loc = d.location?.path;
      const file = path.basename(typeof loc === "string" ? loc : (loc?.file ?? ""));
      return {
        rule: d.category ?? "lint/unknown",
        severity: d.severity ?? "error",
        blockLine: byFile.get(file) ?? 0,
      };
    });
    return { available: true, diagnostics };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// CLI: node plan-lint.mjs <plan.md> [--min-lines N] [--all] — prints JSON, exit 1 if not ok.
export function runCli(argv) {
  const planPath = argv.find((a) => !a.startsWith("--"));
  if (!planPath) {
    console.error("usage: node plan-lint.mjs <plan.md> [--min-lines N] [--all]");
    process.exit(EXIT.fail);
  }
  const minIdx = argv.indexOf("--min-lines");
  // The reference-lane rules run EARLY: on a reference project, the design checkpoint's own verdict
  // (design-provenance over the real docs + ledger) is surfaced as a blocking plan violation.
  const state = readScopeState(REPO_ROOT);
  const referenceProject = isReferenceProject(state);
  const planText = readFileSync(planPath, "utf8");
  const opts = {
    trackedFiles: gitTrackedFiles(),
    lintBlocks: (blocks) => lintBlocksWithBiome(blocks),
    allRules: argv.includes("--all"),
    cliFlags: cliFlagsFromRepo(REPO_ROOT),
    exists: (p) => existsSync(path.join(REPO_ROOT, p)),
    lineCount: (p) => readFileSync(path.join(REPO_ROOT, p), "utf8").split(/\r?\n/).length,
    referenceProject,
    designVerdict: referenceProject ? designProvenanceVerdict({ root: REPO_ROOT, state }) : null,
    // Only the reads the plan DECLARES are checked (readIdsDeclared); a declared id with no read on
    // disk resolves to `absent` inside checkPlanVerdict and blocks.
    videoReads: readIdsDeclared(planText).map((id) => ({
      root: path.join(REPO_ROOT, videoReadDir(id)),
      check: checkPlanVerdict,
    })),
  };
  if (minIdx !== -1) {
    const n = Number(argv[minIdx + 1]);
    if (!Number.isFinite(n)) {
      console.error("--min-lines needs a number");
      process.exit(EXIT.fail);
    }
    opts.minTotalLines = n;
  }
  const verdict = planLintVerdict(planText, opts);
  console.log(JSON.stringify(verdict, null, 2));
  for (const line of cliNotices(verdict)) console.error(line);
  process.exit(EXIT[verdict.verdict] ?? EXIT.fail);
}
