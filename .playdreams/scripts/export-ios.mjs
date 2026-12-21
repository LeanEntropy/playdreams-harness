// Stage 1 of the two-stage iOS build: drive Godot's PROJECT-ONLY iOS export from any Godot project,
// headless, and prove what came out. Godot does NOT emit an `.ipa` — its `.xcarchive` codepath is
// compiled out of non-macOS editor builds, so the engine emits an unsigned **Xcode project** and
// `xcodebuild archive` + `-exportArchive` owns archive/sign, and `xcrun altool` the upload. That
// split is an ENGINE CONSTRAINT, not a project preference, and it is why the iOS lane needs a macOS
// runner at all.
//
//   node export-ios.mjs [--project <dir>] [--preset <name>] [--out <dir>]
//                       [--team-id <id>] [--version <build>] [--short-version <v>]
//                       [--require-framework <name>]... [--no-verify-engine] [--dry-run]
//
// BLOCKING BY DEFAULT. There is no report-only mode and no `--check` flag to forget: every BLOCKER
// exits non-zero. The pipeline this generalizes ran its own preflight WITHOUT its `--check` flag, so
// a genuine blocker (bad bundle id, missing icon) printed and the job went green anyway. A gate you
// have to remember to arm is not a gate.
//
// CREDENTIALS: this script reads a TEAM ID (a public Apple team identifier) and nothing else. It
// never reads, decodes, prints, or transits a certificate, private key, provisioning profile, or App
// Store Connect key. Those live only in CI secrets and only on the runner — see `_ios-export.md`.
import "./lib/help-gate.mjs";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { iosGate } from "./build-verify.mjs";
import { versionFromBin } from "./engine-version.mjs";
import {
  engineVersionCompat,
  outputIsFresh,
  pickGodotBin,
  projectEngineVersion,
} from "./export-android.mjs";
import {
  expectedFrameworks,
  missingFrameworks,
  patchPresetText,
  presetBlockers,
  productNameFor,
  resolveIosPreset,
  sectionKeys,
} from "./export-ios-preset.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import { spawn } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { withPipelineEvent } from "./lib/pipeline-event.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { exportLeakCheck } from "./teardown-leak-guard.mjs";

// The pure preset/expectation half lives in export-ios-preset.mjs (300-line house limit);
// re-exported so importers and tests keep the single import site they had before the split.
export * from "./export-ios-preset.mjs";

const repoRoot = repoRootFrom(import.meta.url);

export function parseArgs(argv, ownProj) {
  const a = {
    project: ownProj,
    preset: null,
    out: null,
    teamId: null,
    version: null,
    shortVersion: null,
    requireFrameworks: [],
    productName: null,
    verifyEngine: true,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === "--project") a.project = path.resolve(argv[++i]);
    else if (v === "--preset") a.preset = argv[++i];
    else if (v === "--out") a.out = path.resolve(argv[++i]);
    else if (v === "--team-id") a.teamId = argv[++i];
    else if (v === "--version") a.version = argv[++i];
    else if (v === "--short-version") a.shortVersion = argv[++i];
    else if (v === "--require-framework") a.requireFrameworks.push(argv[++i]);
    else if (v === "--product-name") a.productName = argv[++i];
    else if (v === "--no-verify-engine") a.verifyEngine = false;
    else if (v === "--dry-run") a.dryRun = true;
    else throw new Error(`export-ios: unknown argument "${v}"`);
  }
  if (!a.out) a.out = path.join(a.project, ".export", "ios");
  return a;
}

// ── I/O helpers (thin, so everything above stays pure) ───────────────────────

export function readGdips(
  gameRoot,
  { existsFn = existsSync, readdirFn = readdirSync, readFileFn = readFileSync } = {},
) {
  const dir = path.join(gameRoot, "ios", "plugins");
  if (!existsFn(dir)) return [];
  const out = [];
  const walk = (d, depth) => {
    if (depth > 3) return;
    for (const e of readdirFn(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.endsWith(".gdip"))
        out.push({ plugin: e.name.replace(/\.gdip$/, ""), text: readFileFn(p, "utf8") });
    }
  };
  try {
    walk(dir, 0);
  } catch {
    /* an unreadable plugin tree yields no expectations, and the caller reports "derived nothing" */
  }
  return out;
}

export function listTree(root, { readdirFn = readdirSync } = {}, depth = 0) {
  if (depth > 6) return [];
  let entries;
  try {
    entries = readdirFn(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    const p = path.join(root, e.name);
    out.push(p);
    // An .xcframework IS a directory; recording it and not descending keeps the list small.
    if (e.isDirectory() && !/\.(xc)?framework$/.test(e.name))
      out.push(...listTree(p, { readdirFn }, depth + 1));
  }
  return out;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  await withPipelineEvent(
    "export-ios",
    async () => {
      const args = parseArgs(process.argv.slice(2), resolveGameRoot(repoRoot));
      loadEnvOrExit(repoRoot);
      // Same contract as export-android: the default target is THIS installation's game dir; --project
      // names an already-resolved Godot project directory on this machine and is used as given.
      const gameRoot = args.project;
      const teamId = args.teamId ?? process.env.APPLE_TEAM_ID ?? null;
      const presetsPath = path.join(gameRoot, "export_presets.cfg");
      const fail = (msg) => {
        console.error(`[export-ios] BLOCKED: ${msg}`);
        process.exit(1);
      };

      const leak = exportLeakCheck(repoRoot, { release: true }); // always --export-release -> archive
      if (leak) fail(leak.message);
      if (!existsSync(presetsPath)) fail(`no export_presets.cfg at ${presetsPath}`);
      const original = readFileSync(presetsPath, "utf8");
      const resolved = resolveIosPreset(original, args.preset);
      if (!resolved.ok) fail(resolved.reason);
      const presetName = resolved.preset.name;
      const options = sectionKeys(original, resolved.preset.options ?? resolved.preset.section);
      const pre = presetBlockers({ options, teamId, presetName });
      for (const w of pre.warnings) console.warn(`[export-ios] WARNING: ${w}`);
      if (pre.blockers.length) {
        for (const b of pre.blockers) console.error(`[export-ios] [X] ${b}`);
        fail(`${pre.blockers.length} blocking preflight finding(s) — nothing was exported`);
      }
      console.log(`[export-ios] preset "${presetName}"  bundle ${pre.bundle}  team ${teamId}`);

      // Engine agreement, same contract as the Android exporter: a mismatch makes every later step
      // meaningless and Godot's own error for it names the templates rather than the binary.
      const projectGodot = path.join(gameRoot, "project.godot");
      const projectGodotText = existsSync(projectGodot) ? readFileSync(projectGodot, "utf8") : "";
      const projectMajorMinor = projectEngineVersion(projectGodotText);
      const picked = pickGodotBin({ projectMajorMinor, env: process.env });
      const binVersion = versionFromBin(picked.bin);
      const compat = engineVersionCompat({
        projectMajorMinor,
        binMajorMinor: binVersion?.majorMinor ?? null,
      });
      console.log(
        `[export-ios] engine ${binVersion?.majorMinor ?? "?"} (${picked.source}) vs project ${projectMajorMinor ?? "?"} — ${compat.status}`,
      );
      // A --dry-run only inspects the preset, and it is the one mode a Windows/Linux developer runs — on a
      // box whose GODOT_BIN legitimately differs from the runner's. Report the mismatch, do not block on
      // it; the real export still refuses.
      if (!compat.ok) {
        if (args.verifyEngine && !args.dryRun) fail(compat.reason);
        console.warn(`[export-ios] WARNING: ${compat.reason}`);
      }

      const expected = expectedFrameworks({
        options,
        gdips: readGdips(gameRoot),
        explicit: [
          ...args.requireFrameworks,
          ...String(process.env.IOS_REQUIRED_FRAMEWORKS ?? "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        ],
      });
      const product = productNameFor({
        options,
        projectGodotText,
        presetName,
        override: args.productName,
      });
      if (args.dryRun) {
        console.log(
          `[export-ios] --dry-run: preflight PASSED; would export "${product}" to ${args.out}`,
        );
        console.log(
          `[export-ios] framework expectations: ${expected.map((e) => `${e.name} (${e.source})`).join(", ") || "NONE DERIVED"}`,
        );
        process.exit(0);
      }

      // Patch the CI-supplied values in, and restore the committed bytes no matter how this ends — a
      // crashed export must not leave the preset dirty for the next run or for the developer's checkout.
      const backup = `${presetsPath}.export-ios-bak`;
      copyFileSync(presetsPath, backup);
      mkdirSync(args.out, { recursive: true });
      const featureGate = await iosGate(repoRoot, gameRoot, presetName, args.shortVersion);
      if (featureGate.refused) fail("build-verify: feature checks did not verify (see above)");
      const startedAtMs = Date.now();
      let code = 1;
      try {
        writeFileSync(
          presetsPath,
          patchPresetText(original, presetName, {
            teamId,
            version: args.version,
            shortVersion: args.shortVersion,
          }),
        );
        code = await new Promise((resolve) => {
          // Godot's iOS export path is an `.ipa` path even under export_project_only — it derives the
          // emitted `.xcodeproj` name from this basename and writes the project tree beside it.
          const target = path.join(args.out, `${product}.ipa`);
          const child = spawn(
            picked.bin,
            ["--headless", "--path", gameRoot, "--export-release", presetName, target],
            { stdio: "inherit", keepEnv: ["APPLE_TEAM_ID"] },
          );
          child.on("error", (e) => {
            console.error(`[export-ios] spawn failed: ${String(e)}`);
            resolve(1);
          });
          child.on("close", (c) => resolve(c ?? 1));
        });
      } finally {
        writeFileSync(presetsPath, readFileSync(backup, "utf8"));
      }
      if (code !== 0) fail(`godot exited ${code}`);

      // Godot reports success on paths that wrote nothing useful, so the exported tree is inspected
      // rather than trusted. Freshness first: a stale tree from a previous run looks exactly like a build.
      const tree = listTree(args.out);
      const xcodeproj = tree.find((p) => p.endsWith(".xcodeproj"));
      if (!xcodeproj)
        fail(`the export reported success but no .xcodeproj is present under ${args.out}`);
      const fresh = outputIsFresh({
        exists: true,
        mtimeMs: statSync(xcodeproj).mtimeMs,
        startedAtMs,
      });
      if (!fresh.ok) fail(fresh.reason);
      if (featureGate.post(xcodeproj).blocked) fail("build-verify: the build did not verify");

      const missing = missingFrameworks(expected, tree);
      if (missing.length) {
        for (const m of missing)
          console.error(
            `[export-ios] [X] declared framework "${m.name}" (${m.source}) is NOT in the exported tree`,
          );
        fail(
          `${missing.length} declared framework(s) missing — a headless export silently skips wiring the editor does interactively`,
        );
      }
      console.log(
        expected.length
          ? `[export-ios] frameworks: ${expected.length} declared, all present${expected.some((e) => e.weak) ? " (some matched on plugin NAME — a weaker assertion than a .gdip binary)" : ""}`
          : "[export-ios] frameworks: NO EXPECTATIONS DERIVED — this check asserted nothing; pin them with --require-framework if the project embeds any",
      );
      console.log(`[export-ios] [V] Xcode project at ${xcodeproj}  (scheme "${product}")`);
      console.log(
        "[export-ios] next: xcodebuild archive + -exportArchive — Godot cannot produce the .ipa",
      );
      // The archive step needs the scheme name; emitting it as a GitHub output keeps the workflow from
      // re-deriving (and disagreeing about) it.
      if (process.env.GITHUB_OUTPUT)
        writeFileSync(process.env.GITHUB_OUTPUT, `scheme=${product}\nxcodeproj=${xcodeproj}\n`, {
          flag: "a",
        });
      process.exit(0);
    },
    { untilExit: true },
  );
}
