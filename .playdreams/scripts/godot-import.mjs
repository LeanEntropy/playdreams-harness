#!/usr/bin/env node
// godot-import — the SANCTIONED way to run a headless Godot import (I020, I033).
//
//   node .playdreams/scripts/godot-import.mjs [projectDir] [--expect <path>]... [--timeout-ms N]
//
// Why a CLI: agents used to read `.env` in the shell to find GODOT_BIN and then hand-type
// `godot --headless --path . --import`. Reading `.env` is blocked (secrets), and the hand-typed pass
// had no timeout, no completeness check and no record of what it touched. This CLI resolves
// GODOT_BIN through the harness env resolver (lib/env-layers.mjs) — the shell never sees `.env` —
// and runs the same pass every runner uses (lib/godot-import.mjs).
//
// Reports: the pass status, every `class_name` still missing from the class cache, and (I033) every
// `.import` sidecar the pass NEWLY created outside the `--expect` paths — an import that silently
// pulls in assets nobody asked for is visible instead of riding along into the next commit.
// projectDir defaults to the game root (config.gameDir).
// Exit (verdict.mjs EXIT): 0 complete · 2 unverifiable (no Godot, timeout, non-zero exit, or a
// class_name still unregistered) · 1 usage error.
import "./lib/script-run.mjs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGameRoot } from "./game-dir.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { DEFAULT_IMPORT_TIMEOUT_MS, projectFiles, runGodotImport } from "./lib/godot-import.mjs";
import { importSidecars, unexpectedImports } from "./lib/import-sidecar.mjs";
import { guardRunnerCli } from "./lib/runner-cli.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

export const IMPORT_CLI_SPEC = {
  usage:
    "usage: godot-import.mjs [projectDir] [--expect <res:// or relative path>]... [--timeout-ms N] [--godot-bin <path>]\n" +
    `  headless import with its own budget (default ${DEFAULT_IMPORT_TIMEOUT_MS / 1000} s); GODOT_BIN from the harness env layers.\n` +
    "  --expect: paths whose new .import files are expected; any other new .import is reported.",
  values: ["expect", "godot-bin"], // godot-bin: this program instead of GODOT_BIN ($upgrade-engine)
  timeout: true,
};

// Pure: every `--expect` value (repeatable; the runner-cli guard keeps only the last).
export function expectPaths(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--expect" && argv[i + 1] !== undefined) out.push(argv[++i]);
    else if (argv[i].startsWith("--expect=")) out.push(argv[i].slice("--expect=".length));
  }
  return out;
}

// Run the pass and build the report. `runFn` / `listFn` injectable for tests.
export async function importProject({
  godotBin,
  projectDir,
  expect = [],
  timeoutMs,
  runFn = runGodotImport,
  listFn = (dir) => importSidecars(projectFiles(dir)),
}) {
  const before = listFn(projectDir);
  const imp = await runFn({ godotBin, projectDir, timeoutMs });
  const after = listFn(projectDir);
  const was = new Set(before);
  return {
    ...imp,
    projectDir,
    newImports: after.filter((f) => !was.has(f)),
    unexpectedImports: unexpectedImports(before, after, expect),
    expect,
  };
}

export async function main(argv = process.argv.slice(2)) {
  const cli = guardRunnerCli(argv, IMPORT_CLI_SPEC); // help / unknown flag exit before any spawn
  const repoRoot = repoRootFrom(import.meta.url);
  loadEnvOrExit(repoRoot); // GODOT_BIN through env-layers — never by reading .env in the shell
  const projectDir = cli.positional[0]
    ? path.resolve(cli.positional[0])
    : resolveGameRoot(repoRoot);
  const r = await importProject({
    godotBin: cli.flags["godot-bin"] || process.env.GODOT_BIN || "godot",
    projectDir,
    expect: expectPaths(argv),
    timeoutMs: cli.timeoutMs ?? undefined,
  });
  if (!r.ok) console.error(`[godot-import] UNVERIFIABLE: ${r.reason}`);
  for (const f of r.unexpectedImports)
    console.error(`[godot-import] new .import outside --expect: ${f}`);
  console.log(JSON.stringify(r));
  process.exit(r.ok ? EXIT.pass : EXIT.unverifiable);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
