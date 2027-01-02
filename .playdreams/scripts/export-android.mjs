// Build a SIGNED Android artifact from any Godot project, headless. Self-discovers the JDK, SDK, and
// keystore (see android-toolchain.mjs) and feeds Godot the env vars that make it sign in process —
// no editor-settings dependency, no separate sign step. Works as the harness build step (default
// project = this one) AND as a machine-global runner via --project <dir>.
//
//   node export-android.mjs [out] [--project <dir>] [--preset <name>] [--release] [--no-verify]
//                           [--no-verify-manifest] [--no-verify-engine] [--track <t>]
//                           [--install-android-build-template [--template-timeout <sec>]]
//
// DEFAULT = debug APK: preset "Android" (export_format=0), signed with the auto-managed DEBUG
//   keystore, out = <project>/.export/android/dbg.apk, verified v2/v3 with apksigner.
// --release = Google Play AAB: preset "Android Release" (export_format=1), signed with the UPLOAD
//   keystore from .env (GODOT_ANDROID_KEYSTORE_RELEASE_{PATH,USER,PASSWORD}), out =
//   <project>/.export/android/release.aab, JAR-signature verified with jarsigner. An explicit
//   --preset / positional out always wins. The project must carry an "Android Release" preset with
//   gradle_build/export_format=1 (see _android-export.md).
import "./lib/help-gate.mjs";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  runTemplateExport,
  TEMPLATE_FLAG,
  TEMPLATE_TIMEOUT_MS,
  templateInstalled,
  templateStep,
} from "./android-build-template.mjs";
import { apksignerLaunch, resolveAndroid, signingEnv } from "./android-toolchain.mjs";
import { apksignerVerdict } from "./apksigner-verdict.mjs";
import { exportGate } from "./build-verify.mjs";
import { versionFromBin } from "./engine-version.mjs";
import { runReleaseGates } from "./export-release-gates.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import { pageSizeReport } from "./lib/android-page-size.mjs";
import { templateAdvice } from "./lib/android-template-version.mjs";
import { buildFindings, RANK } from "./lib/build-findings.mjs";
import { spawnSyncCmd } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { godotExport } from "./lib/godot-export-run.mjs";
import { godotSecrets } from "./lib/godot-secrets.mjs";
import { withPipelineEvent } from "./lib/pipeline-event.mjs";
import { spawnSmokeChild } from "./lib/smoke-child.mjs";
import { recordBuilt } from "./lib/smoke-record.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { buildLeakWarning } from "./teardown-leak-guard.mjs";

// Re-export so existing importers keep the single import site they had before the split.
export { parseSignatureVerify } from "./apksigner-verdict.mjs";
export { runReleaseGates } from "./export-release-gates.mjs";

const repoRoot = repoRootFrom(import.meta.url);
// The game/engine project (project.godot) is the default build target; it may
// live in a subdir (config.gameDir, default "." == repoRoot). The harness .env
// stays at the repo root regardless.
const ownProj = resolveGameRoot(repoRoot);
// The ONLY secrets the Godot export child (Godot -> Gradle -> Java) receives: the signing keystore.
export const GODOT_EXPORT_KEEP = ["GODOT_ANDROID_KEYSTORE_*"];

// Pure: parse CLI args into a resolved build request. ownProj = the default project (the one this
// script lives in); --project overrides it; a bare positional is the explicit output path. DEBUG
// (default) → APK via the "Android" preset. --release → signed AAB via the "Android Release" preset
// (export_format=1) for Google Play. An explicit --preset / positional out always wins.
export function parseArgs(argv, ownProj) {
  let project = ownProj,
    preset = null,
    release = false,
    verify = true,
    verifyManifest = true,
    verifyEngine = true,
    track = "production",
    out = null,
    installTemplate = false,
    templateTimeoutMs = TEMPLATE_TIMEOUT_MS;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--project") project = path.resolve(argv[++i]);
    else if (argv[i] === TEMPLATE_FLAG) installTemplate = true;
    else if (argv[i] === "--template-timeout") templateTimeoutMs = Number(argv[++i]) * 1000;
    else if (argv[i] === "--preset") preset = argv[++i];
    else if (argv[i] === "--release") release = true;
    else if (argv[i] === "--no-verify") verify = false;
    else if (argv[i] === "--no-verify-manifest") verifyManifest = false;
    else if (argv[i] === "--no-verify-engine") verifyEngine = false;
    else if (argv[i] === "--track") track = argv[++i];
    else if (!argv[i].startsWith("--")) out = path.resolve(argv[i]);
  }
  if (!preset) preset = release ? "Android Release" : "Android";
  if (!out) out = path.join(project, ".export", "android", release ? "release.aab" : "dbg.apk");
  if (!(templateTimeoutMs > 0)) templateTimeoutMs = TEMPLATE_TIMEOUT_MS;
  return {
    project,
    preset,
    release,
    verify,
    verifyManifest,
    verifyEngine,
    track,
    out,
    installTemplate,
    templateTimeoutMs,
  };
}

// ── engine/binary version agreement ──────────────────────────────────────────────────────────────
// Godot refuses to export when the resolved binary and the INSTALLED EXPORT TEMPLATES disagree, and it
// says so in a way that reads like a template problem rather than a "you pointed GODOT_BIN at the wrong
// engine" problem. A fresh box or worktree hits this immediately: GODOT_BIN resolved to 4.6.2 while the
// project is 4.7. Catch it BEFORE spawning, and pick a matching binary when the box has one.

// Pure: the engine version a project declares, from project.godot's config/features (anywhere in the
// list, so also after "C#").
export function projectEngineVersion(projectGodotText) {
  const m = /config\/features=PackedStringArray\([^)\r\n]*?"(\d+)\.(\d+)(?:\.\d+)?"/.exec(
    projectGodotText || "",
  );
  return m ? `${m[1]}.${m[2]}` : null;
}

// Pure: which GODOT_BIN to use for a project on this version. A per-version override
// (`GODOT_BIN_4_7`) wins when the project declares that version, so a box with several engines
// installed builds each project with its own — otherwise fall back to plain GODOT_BIN.
export function pickGodotBin({ projectMajorMinor, env = {} }) {
  if (projectMajorMinor) {
    const key = `GODOT_BIN_${projectMajorMinor.replace(".", "_")}`;
    if (env[key]) return { bin: env[key], source: key };
  }
  if (env.GODOT_BIN) return { bin: env.GODOT_BIN, source: "GODOT_BIN" };
  return { bin: "godot", source: "PATH" };
}

// Pure: do the project and the binary agree? A mismatch is a warning and never stops a build: Godot itself
// decides if it can export, and this explains its error when it can't.
export function engineVersionCompat({ projectMajorMinor, binMajorMinor }) {
  if (!projectMajorMinor)
    return {
      ok: true,
      status: "unknown-project",
      reason: "project.godot declares no config/features version",
    };
  if (!binMajorMinor)
    return { ok: true, status: "unknown-bin", reason: "could not read the Godot binary's version" };
  if (projectMajorMinor === binMajorMinor)
    return { ok: true, status: "match", reason: `both ${projectMajorMinor}` };
  return {
    ok: false,
    status: "mismatch",
    reason:
      `project declares Godot ${projectMajorMinor} but the resolved binary is ${binMajorMinor} — the export ` +
      `templates will not match and the export fails (or silently upgrades the project). Point GODOT_BIN at a ` +
      `${projectMajorMinor} engine, or set GODOT_BIN_${projectMajorMinor.replace(".", "_")} to it`,
  };
}

// Pure: did THIS run actually write the artifact we are about to verify? The GUI export path writes to
// the preset's `export_path` and drifts to `<name>_2.apk` when the target exists/is locked, so a
// re-export leaves DECOY files that look like the build and a later step verifies the wrong bytes. The
// CLI passes an explicit output path, but that only helps if the file at that path is genuinely fresh —
// a stale artifact from a previous run is exactly what a decoy failure looks like. Assert freshness.
export function outputIsFresh({ exists, mtimeMs, startedAtMs }) {
  if (!exists)
    return {
      ok: false,
      reason: "the export reported success but wrote no file at the output path",
    };
  // 2s of slack: filesystem mtime granularity, not a real window for a stale file to slip through.
  if (!(mtimeMs >= startedAtMs - 2000))
    return {
      ok: false,
      reason:
        `the file at the output path is OLDER than this run (mtime ${new Date(mtimeMs).toISOString()}) — ` +
        `the export wrote somewhere else (check the preset's export_path for a drifted '_2' target) and ` +
        `this is a stale decoy, not the build you just made`,
    };
  return { ok: true, reason: "written by this run" };
}

// Pure: did jarsigner confirm the bundle is signed? An .aab is JAR-signed (v1) and apksigner cannot
// read a bundle, so release AAB verification uses `jarsigner -verify`, which prints "jar verified."
// on success. (Play App Signing later re-signs the app; this only proves the UPLOAD key signed it.)
export function parseJarsignerVerify(stdout) {
  return /(^|\n)\s*jar verified\.?/i.test(stdout || "");
}

// Pure: should the run exit 0? --no-verify waives the check; otherwise the apk must be CONFIRMED
// signed: apksigner present AND a v2/v3 signature. The caller asks this only when the check ran. A
// check that could not run is a warning ("not checked"), not an unsigned app.
export function isSignedOk({ verify, apksignerPresent, v2, v3 }) {
  if (!verify) return true;
  if (!apksignerPresent) return false;
  return !!(v2 || v3);
}

// Pure: read display/window/handheld/orientation out of project.godot text. Godot 4.x
// expects an INTEGER enum (0=Landscape, 1=Portrait, ...). A legacy Godot-3 STRING value
// ("portrait") is silently cast to int 0 == Landscape by the Android exporter — so the
// apk ships LANDSCAPE while project.godot "looks" correct. Flag that trap.
export function checkOrientation(projectGodotText) {
  const m = /display\/window\/handheld\/orientation\s*=\s*(.+)/.exec(projectGodotText || "");
  if (!m) return { present: false };
  const raw = m[1].trim();
  const isString = /^["']/.test(raw);
  return { present: true, raw, isString, isPortrait: !isString && Number(raw) === 1 };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  await withPipelineEvent(
    "export-android",
    async () => {
      const { project, preset, release, verify, verifyManifest, verifyEngine, track, out, ...a } =
        parseArgs(process.argv.slice(2), ownProj);
      mkdirSync(path.dirname(out), { recursive: true });

      // GODOT_BIN comes from the harness project's .env; the local .env wins over a global OS var.
      // The .env lives at the repo root, not inside the game subdir.
      loadEnvOrExit(repoRoot);

      // Resolve the engine BEFORE anything else: a version disagreement makes every later step
      // meaningless, and Godot's own error for it names the templates rather than the binary.
      const projectGodotPath = path.join(project, "project.godot");
      const projectGodotText = existsSync(projectGodotPath)
        ? readFileSync(projectGodotPath, "utf8")
        : "";
      const projectMajorMinor = projectEngineVersion(projectGodotText);
      const picked = pickGodotBin({ projectMajorMinor, env: process.env });
      const godot = picked.bin;
      // `versionFromBin` needs a real path — a bare `godot` off PATH resolves to null, which reads as
      // "unknown" and never blocks.
      const binVersion = versionFromBin(godot);
      const compat = engineVersionCompat({
        projectMajorMinor,
        binMajorMinor: binVersion?.majorMinor ?? null,
      });
      console.log(
        `[export-android] engine ${binVersion?.majorMinor ?? "?"} (${picked.source}: ${godot}) vs project ${projectMajorMinor ?? "?"} — ${compat.status}`,
      );
      const findings = buildFindings({ tag: "export-android" });
      const stop = (code) => {
        findings.print(); // one of them may be the reason
        process.exit(code);
      };
      if (!compat.ok && verifyEngine) findings.add(RANK.setup, compat.reason);

      const tools = resolveAndroid(process.env);
      if (!tools.jdk)
        console.warn(
          "[export-android] WARNING: no JDK found — Godot can't sign; output will be UNSIGNED. Run android-doctor.",
        );
      if (!release && !tools.keystore)
        console.warn(
          "[export-android] WARNING: no debug keystore found — run `android-doctor --fix` to generate one.",
        );
      if (release && !tools.releaseKeystore)
        console.warn(
          "[export-android] WARNING: --release but no RELEASE (upload) keystore — set GODOT_ANDROID_KEYSTORE_RELEASE_{PATH,USER,PASSWORD} in .env (android-doctor manages only the DEBUG keystore). The AAB will be UNSIGNED.",
        );
      const env = signingEnv(process.env, tools, { release });

      const relKeystore = release ? tools.releaseKeystore : tools.keystore;
      console.log(`[export-android] project ${project}`);
      console.log(
        `[export-android] -> ${out}  (${release ? "release AAB" : "debug APK"}, jdk=${tools.jdk ? "yes" : "NO"}, keystore=${relKeystore ? "yes" : "NO"})`,
      );

      // Orientation trap: a STRING orientation in project.godot casts to 0=Landscape on export.
      if (projectGodotText) {
        const ori = checkOrientation(projectGodotText);
        if (ori.present && ori.isString)
          console.warn(
            `[export-android] WARNING: display/window/handheld/orientation is a STRING (${ori.raw}); Godot 4.x expects an INT enum (1=portrait). The exporter casts the string to 0=LANDSCAPE — the apk will ship landscape. Set it to the integer 1 for portrait.`,
          );
      }

      // No finding below stops the build. What must not reach a store is refused at the upload.
      findings.add(RANK.ship, buildLeakWarning(repoRoot) ?? "");
      // Only a password or key inside the app waits for the user's word.
      const secrets = godotSecrets({
        root: repoRoot,
        project,
        preset,
        platform: "android",
        tag: "export-android",
      });
      secrets.before();
      // Feature checks + accepted work on this snapshot (build-verify.mjs), run after the build.
      const featureGate = await exportGate({
        repoRoot,
        project,
        preset,
        distribution: release,
        track: release ? track : null,
        godotBin: godot,
      });
      const flag = release ? "--export-release" : "--export-debug";
      const exportStartedAtMs = Date.now();
      const tpl = templateStep({
        requested: a.installTemplate,
        installed: templateInstalled(project),
      });
      const advice = templateAdvice({ project, preset, godot, sdk: tools.sdk });
      for (const text of advice.warnings) findings.add(RANK.setup, text);
      for (const text of [tpl.note, ...advice.notes].filter(Boolean))
        console.log(`[export-android] ${text}`);
      const godotArgs = ["--headless", "--path", project, flag, preset, out];
      if (tpl.install) godotArgs.splice(3, 0, TEMPLATE_FLAG);
      const afterExport = async (code) => {
        if (code !== 0) {
          console.error(`[export-android] godot exited ${code}`);
          stop(code ?? 1);
        }

        // Prove the bytes we are about to sign-verify were written by THIS run. A green exit over a stale
        // decoy is how "we fixed the wrong apk" survived several rounds.
        const fresh = outputIsFresh({
          exists: existsSync(out),
          mtimeMs: existsSync(out) ? statSync(out).mtimeMs : 0,
          startedAtMs: exportStartedAtMs,
        });
        if (!fresh.ok) {
          console.error(`[export-android] OUTPUT NOT FRESH: ${fresh.reason}`);
          stop(1);
        }
        secrets.after(out);
        const pages = pageSizeReport(out, "godot");
        if (pages.warning) findings.add(RANK.ship, pages.warning);
        if (pages.note) console.log(`[export-android] ${pages.note}`);
        if (project === ownProj)
          recordBuilt(repoRoot, "android", `export-android.mjs${release ? " --release" : ""}`);
        // Re-snapshot (nothing may have changed mid-export) and record the artifact's build.
        for (const text of (await featureGate.post(out)).failures)
          findings.add(RANK.broken, `feature check: ${text}`);

        let signedOk;
        if (release) {
          // AAB: apksigner can't read a bundle — verify the JAR (v1) signature with jarsigner.
          if (verify && tools.jarsigner) {
            const v = spawnSyncCmd(tools.jarsigner.path, ["-verify", "-verbose", out], {
              encoding: "utf8",
              env,
            });
            signedOk = parseJarsignerVerify(v.stdout);
            console.log(
              `[export-android] aab signature (jarsigner): ${signedOk ? "verified" : "NOT verified"}`,
            );
          } else if (verify) {
            const text =
              "the .aab signature was not checked: jarsigner was not found (needs a JDK)";
            findings.add(RANK.unchecked, text);
            signedOk = true;
          } else {
            console.log("[export-android] (--no-verify: skipped .aab signature verify)");
            signedOk = true;
          }
          console.log(
            `[export-android] upload: node .playdreams/scripts/store-deploy.mjs bundle --store play --release update --project "${project}" --artifact "${out}"`,
          );
        } else {
          // APK: confirm the v2/v3 signature with apksigner (the debug path).
          let v2 = false,
            v3 = false,
            unchecked = false;
          if (verify && tools.apksigner) {
            // Confirm the apk actually came out signed — stdout, stderr AND exit status (I041).
            const [cmd, first] = apksignerLaunch(tools);
            const av = apksignerVerdict(
              spawnSyncCmd(cmd, [...first, "verify", "--verbose", out], {
                encoding: "utf8",
                env,
              }),
            );
            ({ v2, v3 } = av);
            console.log(`[export-android] signature: ${av.status.toUpperCase()} — ${av.reason}`);
            unchecked = av.status === "unverifiable" && av.reason;
          } else if (verify) {
            unchecked = "apksigner was not found (install the SDK build-tools)";
          } else {
            console.log("[export-android] (--no-verify: skipped signature verify)");
          }
          if (unchecked)
            findings.add(RANK.unchecked, `the .apk signature was not checked: ${unchecked}`);
          signedOk = unchecked
            ? true
            : isSignedOk({ verify, apksignerPresent: !!tools.apksigner, v2, v3 });
          console.log(`[export-android] install: adb install -r "${out}"`);
        }

        // A --release AAB that signed OK also gets the Tier-0 manifest check and the Tier-0.5 package
        // audit: three unlaunchable AABs shipped because only the signature was ever checked. A failure
        // is a warning here and a recorded verdict, which refuses the store upload.
        if (signedOk && release) {
          try {
            const gate = await runReleaseGates(out, project, { verifyManifest, track });
            for (const f of gate.findings) findings.add(f.rank, f.text);
            if (gate.pass)
              console.log(
                "[export-android] release gates: PASS (manifest + package audit + placeholder provenance)",
              );
          } catch (e) {
            findings.add(RANK.unchecked, `the release checks could not run: ${e?.message ?? e}`);
          }
          secrets.record(out);
        }
        if (!signedOk)
          console.error(
            `[export-android] NOT SIGNED: ${out} was built, but it has no valid signature. Check the ${release ? "upload key in .env (GODOT_ANDROID_KEYSTORE_RELEASE_*)" : "debug keystore (android-doctor --fix)"}.`,
          );
        secrets.done();
        findings.print({ built: true });
        process.exit(signedOk ? 0 : 1);
      };
      const spawnOpts = { env, keepEnv: GODOT_EXPORT_KEEP };
      if (tpl.install) {
        // Template install is timeout-supervised: headless, Godot can hang in a headless editor (I042).
        const r = await runTemplateExport({
          cmd: godot,
          args: godotArgs,
          project,
          timeoutMs: a.templateTimeoutMs,
          spawnOpts,
        });
        if (!r.ok) {
          console.error(`[export-android] ${r.status.toUpperCase()}: ${r.reason}`);
          stop(1);
        }
        await afterExport(0);
      } else {
        const r = await godotExport({
          start: () =>
            spawnSmokeChild(godot, godotArgs, { stdio: ["ignore", "pipe", "pipe"], ...spawnOpts }),
          out,
          what: "the Android build",
          limits: timeLimits(repoRoot),
          onOutput: (d, to) => process[to].write(d),
          say: (line) => console.log(`[export-android] ${line}`),
        });
        if (r.note) console.log(`[export-android] ${r.note}`);
        if (r.error) console.error("[export-android] spawn failed:", String(r.error));
        if (r.unfinished) console.error(`[export-android] ${r.reason}`);
        if (r.error || r.unfinished) stop(1);
        await afterExport(r.code ?? 1);
      }
    },
    { untilExit: true },
  );
}
