// The install-into CLI for install PROFILES (lib/install-profile.mjs).
//   node .playdreams/scripts/install-into.mjs <dir> --profile art   -> the art studio, no engine
//   node .playdreams/scripts/install-into.mjs <dir>                 -> re-install (keeps the profile)
//   node .playdreams/scripts/install-into.mjs <dir> --engine <e>    -> over an art install: promotion
//                                                                      to a full install (engine path)
// install-into.mjs passes `install` and `writeHarnessVersion` in (importing it back would cycle).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { composeMcp } from "../mcp-build.mjs";
import { CODEX_CONFIG_REL, CODEX_TRUST_HINT } from "./codex-mcp-config.mjs";
import { execFileSync } from "./env-child.mjs";
import { isGitRepo, nextStepLines } from "./install-next-steps.mjs";
import { hashOf, profileOf, profileSource, readProfile } from "./install-profile.mjs";
import { installTrialStep } from "./install-sign-in.mjs";

const CONFIG_REL = ".playdreams/config.json";
const readJson = (p) => {
  try {
    return JSON.parse(nodeFs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};
const optOf = (argv, k) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : undefined;
};

/**
 * Handle a profile run. → an exit code when handled, or null to fall through to the engine path
 * (`--engine` given: a full install, which is also the promotion of an art install).
 */
export async function runProfileCli({ argv, target, sourceRoot, install, writeHarnessVersion }) {
  const requested = optOf(argv, "--profile");
  const engine = optOf(argv, "--engine");
  const cfg = readJson(nodePath.join(target, CONFIG_REL)) ?? {};
  if (requested !== undefined && engine) {
    console.error("[install] pass --engine (a full install) or --profile art, not both");
    return 2;
  }
  if (engine) return null;
  const name = requested ?? profileOf(cfg);
  if (requested !== undefined && profileOf({ installProfile: requested }) !== requested) {
    console.error(`[install] unknown --profile ${requested} (known: art)`);
    return 2;
  }
  if (name === "full") return null;
  if (cfg.engine && cfg.installProfile !== name) {
    console.error(
      `[install] ${target} is a full ${cfg.engine} install; the ${name} profile installs into a new or ${name}-only folder`,
    );
    return 2;
  }
  const dryRun = argv.includes("--dry-run");
  const report = install({
    sourceRoot,
    targetRoot: target,
    profile: name,
    engine: null,
    force: argv.includes("--force"),
    dryRun,
    migrateExternal: false,
  });
  if (!dryRun) {
    const cp = nodePath.join(target, CONFIG_REL);
    const c = readJson(cp) ?? {};
    if (c.installProfile !== name) {
      c.installProfile = name;
      nodeFs.writeFileSync(cp, `${JSON.stringify(c, null, 2)}\n`);
    }
    writeHarnessVersion({ sourceRoot, targetRoot: target, report });
    // The target's own copies: .claude/ projected for the profile, then .mcp.json and the unified
    // .codex/config.toml composed for it.
    for (const [script, args] of [
      ["projection-build.mjs", ["--prune"]],
      ["mcp-build.mjs", []],
    ]) {
      try {
        execFileSync(
          process.execPath,
          [nodePath.join(target, ".playdreams/scripts", script), ...args],
          { cwd: target, stdio: "ignore" },
        );
      } catch {
        console.log(`[install] run manually: node .playdreams/scripts/${script} ${args.join(" ")}`);
      }
    }
  }
  console.log(`[install] ${dryRun ? "DRY RUN — " : ""}target: ${target} (profile ${name})`);
  console.log(
    `[install] copied ${report.copied.length}, unchanged ${report.unchanged.length}, withheld ${report.profileForeignSkipped}, removed ${report.engineForeignRemoved.length}`,
  );
  for (const p of report.engineForeignKept) console.log(`[install] kept (customized): ${p}`);
  if (!dryRun && nodeFs.existsSync(nodePath.join(target, CODEX_CONFIG_REL)))
    console.log(`[install] ${CODEX_TRUST_HINT}`);
  const trial = installTrialStep({ argv, dryRun });
  if (trial.warning) console.log(`[install] warning: ${trial.warning}`);
  const lines = nextStepLines({ profile: name, trial, gitRepo: isGitRepo(target), dryRun });
  for (const line of lines) console.log(line);
  return 0;
}

/**
 * Before a promotion (`--engine <e>` over an art install): delete each art SEED the project still
 * holds unchanged, so install() seeds the full stock version in its place. A changed seed is kept
 * and named (CLAUDE.md is the project's; a changed settings.json is merged by install()).
 */
export function prepareProfileLeave({ target, sourceRoot, dryRun = false, fsLike = nodeFs }) {
  const cfg = readJson(nodePath.join(target, CONFIG_REL)) ?? {};
  const name = profileOf(cfg);
  const profile = readProfile(fsLike, sourceRoot, name);
  if (!profile) return { leaving: null, removed: [], kept: [] };
  const removed = [];
  const kept = [];
  const plan = { name, profile };
  for (const rel of [...Object.keys(profile.seeds ?? {}), ".mcp.json"]) {
    const abs = nodePath.join(target, rel);
    if (!fsLike.existsSync(abs)) continue;
    const seed = profileSource(fsLike, sourceRoot, plan, rel, composeMcp);
    if (hashOf(String(fsLike.readFileSync(abs))) !== hashOf(seed)) {
      if (rel !== CONFIG_REL) kept.push(rel);
      continue;
    }
    if (!dryRun) fsLike.rmSync(abs, { force: true });
    removed.push(rel);
  }
  return { leaving: name, removed, kept };
}
