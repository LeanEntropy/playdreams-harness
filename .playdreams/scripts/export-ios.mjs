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
// WHAT IT FINDS IS A WARNING: if Godot can export, there is a project. Only a password or key inside the
// game waits for the user. The serious findings are saved, and verify-ipa.mjs refuses the upload for them.
//
// CREDENTIALS: this script reads a TEAM ID (a public Apple team identifier) and nothing else. It
// never reads, decodes, prints, or transits a certificate, private key, provisioning profile, or App
// Store Connect key. Those live only in CI secrets and only on the runner — see `_ios-export.md`.
import "./lib/help-gate.mjs";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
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
import { buildFindings, RANK } from "./lib/build-findings.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { godotExport } from "./lib/godot-export-run.mjs";
import { godotSecrets } from "./lib/godot-secrets.mjs";
import { listTree, readGdips } from "./lib/ios-export-files.mjs";
import { saveIosFindings } from "./lib/ios-upload-findings.mjs";
import { chosenFrom } from "./lib/pick-preset.mjs";
import { withPipelineEvent } from "./lib/pipeline-event.mjs";
import { spawnSmokeChild } from "./lib/smoke-child.mjs";
import { recordBuilt } from "./lib/smoke-record.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { buildLeakWarning } from "./teardown-leak-guard.mjs";

// The pure preset/expectation half lives in export-ios-preset.mjs (300-line house limit);
// re-exported so importers and tests keep the single import site they had before the split.
export * from "./export-ios-preset.mjs";
export { listTree, readGdips } from "./lib/ios-export-files.mjs";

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
      const findings = buildFindings({ tag: "export-ios" });
      const fail = (msg) => {
        console.error(`[export-ios] FAILED: ${msg}`);
        findings.print(); // one of them may be the reason
        process.exit(1);
      };

      // What is wrong with the game or its settings is a warning: Godot decides if it can export.
      findings.add(RANK.ship, buildLeakWarning(repoRoot) ?? "");
      if (!existsSync(presetsPath)) fail(`no export_presets.cfg at ${presetsPath}`);
      const original = readFileSync(presetsPath, "utf8");
      const resolved = resolveIosPreset(original, args.preset);
      if (!resolved.ok) fail(resolved.reason);
      const presetName = resolved.preset.name;
      const options = sectionKeys(original, resolved.preset.options ?? resolved.preset.section);
      const pre = presetBlockers({ options, teamId, presetName });
      for (const b of pre.blockers) findings.add(RANK.ship, b);
      for (const w of pre.warnings) findings.add(RANK.setup, w);
      console.log(
        `[export-ios] preset "${presetName}"${chosenFrom(resolved.among)}  bundle ${pre.bundle || "none"}  team ${teamId ?? "none"}`,
      );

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
      if (!compat.ok && args.verifyEngine) findings.add(RANK.setup, compat.reason);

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
        console.log(`[export-ios] --dry-run: would export "${product}" to ${args.out}`);
        console.log(
          `[export-ios] framework expectations: ${expected.map((e) => `${e.name} (${e.source})`).join(", ") || "NONE DERIVED"}`,
        );
        findings.print();
        process.exit(0);
      }

      const secrets = godotSecrets({
        root: repoRoot,
        project: gameRoot,
        preset: presetName,
        platform: "ios",
        tag: "export-ios",
      });
      secrets.before();

      // Patch the CI-supplied values in, and restore the committed bytes no matter how this ends — a
      // crashed export must not leave the preset dirty for the next run or for the developer's checkout.
      const backup = `${presetsPath}.export-ios-bak`;
      copyFileSync(presetsPath, backup);
      mkdirSync(args.out, { recursive: true });
      const featureGate = await iosGate(
        repoRoot,
        gameRoot,
        presetName,
        args.shortVersion,
        picked.bin,
      );
      const startedAtMs = Date.now();
      let code = 1;
      let unfinished;
      try {
        writeFileSync(
          presetsPath,
          patchPresetText(original, presetName, {
            teamId,
            version: args.version,
            shortVersion: args.shortVersion,
            projectOnly: true,
          }),
        );
        // Godot's iOS export path is an `.ipa` path even under export_project_only — it derives the
        // emitted `.xcodeproj` name from this basename and writes the project tree beside it.
        const target = path.join(args.out, `${product}.ipa`);
        const r = await godotExport({
          start: () =>
            spawnSmokeChild(
              picked.bin,
              ["--headless", "--path", gameRoot, "--export-release", presetName, target],
              { stdio: ["ignore", "pipe", "pipe"], keepEnv: ["APPLE_TEAM_ID"] },
            ),
          out: path.join(args.out, `${product}.xcodeproj`),
          what: "the iOS build",
          limits: timeLimits(repoRoot),
          onOutput: (d, to) => process[to].write(d),
          say: (line) => console.log(`[export-ios] ${line}`),
        });
        if (r.note) console.log(`[export-ios] ${r.note}`);
        if (r.error) console.error(`[export-ios] spawn failed: ${String(r.error)}`);
        unfinished = r.reason;
        code = r.code ?? 1;
      } finally {
        writeFileSync(presetsPath, readFileSync(backup, "utf8"));
      }
      if (code !== 0) fail(unfinished ?? `godot exited ${code}`);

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
      secrets.after(args.out);
      if (path.resolve(gameRoot) === path.resolve(resolveGameRoot(repoRoot)))
        recordBuilt(repoRoot, "ios", "export-ios.mjs");
      for (const text of (await featureGate.post(xcodeproj)).failures)
        findings.add(RANK.broken, `feature check: ${text}`);

      const missing = missingFrameworks(expected, tree);
      for (const m of missing)
        findings.add(
          RANK.broken,
          `declared framework "${m.name}" (${m.source}) is NOT in the exported project: a headless export skips wiring that the editor does`,
        );
      console.log(
        expected.length
          ? missing.length
            ? `[export-ios] frameworks: ${missing.length} of ${expected.length} declared are missing`
            : `[export-ios] frameworks: ${expected.length} declared, all present${expected.some((e) => e.weak) ? " (some matched on plugin NAME — a weaker assertion than a .gdip binary)" : ""}`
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
      saveIosFindings(repoRoot, "export", findings.serious());
      saveIosFindings(repoRoot, "secrets", secrets.found);
      secrets.done();
      findings.print({ built: true });
      process.exit(0);
    },
    { untilExit: true },
  );
}
