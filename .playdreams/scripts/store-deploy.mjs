// App-store deploy orchestrator — a headless wrapper over Fastlane (supply = Google Play, deliver/
// pilot/precheck = Apple App Store) for the store UPLOAD + METADATA layer. Engine-agnostic: it operates
// on a compiled artifact (.aab/.apk/.ipa); building that artifact is the engine's job (export-android.mjs
// et al.). Mirrors export-android.mjs conventions: self-discovery, lib/env-layers.mjs, JSON to stdout, graceful
// *_missing degradation (never a false success), pure fns exported + colocated tests, entrypoint guard.
//
//   node store-deploy.mjs preflight [--store play|apple] [--project <dir>]
//   node store-deploy.mjs init --store play|apple [--project <dir>]
//   node store-deploy.mjs validate --store play|apple [--release new|update] [--project <dir>] [--artifact <path>]
//   node store-deploy.mjs upload --store play|apple --release new|update [--track internal|..] [--rollout 0.1] [--dry-run] [--submit] [--testflight] [--publish-metadata [--app-version x.y.z] [--skip-screenshots] [--overwrite-screenshots] | --release-notes-only] [--artifact <path> | --version-code N [--from-track internal]]
//   node store-deploy.mjs approve --manifest <id>   (the person, in their own terminal)
//   node store-deploy.mjs bundle --store play|apple --release new|update [--project <dir>] [--out <dir>] [--artifact <path>]
//
// SAFE BY DEFAULT: an upload is BINARY ONLY. The listing tree (metadata, images, screenshots,
// changelogs) is pushed only under `--publish-metadata`, because Play listing copy is APP-LEVEL — an
// internal-track AAB upload that carries metadata rewrites the PRODUCTION listing. Every push (opt-in
// or not) is snapshotted and appended to the publish ledger first (publish-ledger.mjs), and a
// metadata publish is FAIL-CLOSED on that snapshot.
//
// A Play upload is fail-closed on release verification (WS-D): a binary upload needs --artifact (.aab/.apk)
// with a passing release-verify.json record; a closed|open|production PROMOTION references --version-code N
// (no binary). See resolveUploadPlan.
//
// Exit: preflight/init = 0 (informational). bundle = 0, or 1 when its folder holds other things. validate = 0 ready / 1 blocked (the checklist-as-gate).
// upload = 0 on a clean drive (or dry-run) / 1 when ruby/bundler/fastlane/credentials are missing OR the
// release-verify gate blocks (unverified binary / missing evidence / bad track).
//
// ROOTS: `--project <dir>` sets both roots at once (the common case). When the fastlane metadata tree and
// the Ruby/bundler toolchain live in DIFFERENT places — a gameDir layout with fastlane/ under Game/ and the
// real Gemfile.lock elsewhere — split them: `--metadata-root <dir>` (fastlane/, store-bundle/) and
// `--toolchain-root <dir>` (Gemfile, and the cwd `bundle exec` runs in). Each defaults to `--project`.
//
// Uploads run `bundle exec fastlane` when the project pins a Gemfile (init scaffolds one) so the pinned
// gem versions are used; a project with no Gemfile falls back to bare `fastlane`. Decision + setup
// guardrails (Ruby+Fastlane over a Node uploader; commit Gemfile.lock; CI-runner note): _store-deployment.md.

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
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  BundleFolderError,
  copyChecked,
  emptyBundleFolder,
  listFiles,
  readBundleFolder,
  withoutPaths,
} from "./lib/bundle-folder.mjs";
import { spawnSyncCmd } from "./lib/env-child.mjs";
import { EnvConfigError, resolveEnv } from "./lib/env-layers.mjs";
import {
  isJsProject,
  JS_TIERS,
  JS_UPLOAD_REFUSAL,
  jsUploadRefusal,
} from "./lib/js-upload-rule.mjs";
import { withPipelineEvent } from "./lib/pipeline-event.mjs";
import { appleSendNotice, fastlaneVersion, withPrivateHome } from "./lib/release-apple-tool.mjs";
import {
  APPLE_KEY,
  fastlaneEnv,
  fastlaneSettings,
  flagRefusal,
  optionRefusal,
} from "./lib/release-args.mjs";
import {
  authorizeUpload,
  laneApproval,
  laneOutcome,
  parseTrackVersionCodes,
  reconcileCommand,
} from "./lib/release-commands.mjs";
import { reconcile, recordOutcome, releaseGate } from "./lib/release-gate.mjs";
import { releaseApprovalRuby, rubyArgs } from "./lib/release-lane-ruby.mjs";
import { writeManifest } from "./lib/release-manifest.mjs";
import { landedTracks, listingFixes, releasePlanCommand } from "./lib/release-plan.mjs";
import { promotionRecord, recordsOfVersion } from "./lib/release-records.mjs";
import { dropCopy, sameHash } from "./lib/release-send.mjs";
import { approveCommand } from "./lib/release-terminal.mjs";
import { listingTreeHash, releaseRootFor, uploadManifest } from "./lib/release-upload.mjs";
import { placeholderVerdict } from "./placeholder-verify.mjs";
import {
  captureSnapshot,
  publishGate,
  readLedger,
  recordPublish,
  recordPublishResult,
} from "./publish-ledger.mjs";
import { ledgerRootFor } from "./publish-ledger-root.mjs";
import {
  readRecords,
  recordPlaceholderGate,
  sha256File,
  verifyForUpload,
} from "./release-verify-record.mjs";
import { buildBundlePlan, runtimeLaunchStatus } from "./store-bundle.mjs";
import { claimsItem } from "./store-claims.mjs";
import { iosFastfileContent } from "./store-deploy-fastfile-ios.mjs";
import { notesOnlyArgs, notesOnlyPlan } from "./store-notes-only.mjs";
import { shotProvenanceItem } from "./store-shot-provenance.mjs";
import {
  checkTextField,
  evaluateChecklist,
  FLOWS,
  loadSpec,
  pngInfo,
  STORES,
} from "./store-spec.mjs";
import { APP_LEVEL_FILES } from "./store-spec-apple.mjs";
import { exportLeakCheck } from "./teardown-leak-guard.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OWN_PROJ = path.resolve(HERE, "..", "..");
// The ONLY secrets the fastlane child receives (lib/env-child.mjs scrubs every other one).
export const FASTLANE_KEEP = [
  "APPLE_ASC_*",
  "APPLE_APP_BUNDLE_ID",
  "APPLE_TEAM_ID",
  "GOOGLE_PLAY_*",
  "IOS_DIST_P12_*",
  "MATCH_*",
];

// ---- pure arg parsing -------------------------------------------------------
// Both roots, most-specific-wins: the TARGET project first, the harness's own root as a fallback
// layer, then the publisher file the target declares, then the OS env. Returns { env } or
// { env, scrub } or { error } — never throws, so the CLI can answer in its JSON contract.
export function resolveDeployEnv({ project, ownProj = OWN_PROJ, osEnv = process.env, pathCtx }) {
  try {
    const r = resolveEnv({ root: project, fallbackRoots: [ownProj], osEnv, pathCtx });
    return { env: r.env, scrub: r.scrub };
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    return { error: { error: "env_config", code: e.code, detail: e.message } };
  }
}

// The entry's env step: copy the resolved config (and its publisher-keys marker) into `target`, and
// hand back the scrub set every spawn below must receive explicitly.
export function applyDeployEnv({ target = process.env, ...opts }) {
  const r = resolveDeployEnv(opts);
  if (!r.error) Object.assign(target, r.env);
  return r;
}

export const runFastlane = ({ inv, argsList, cwd, scrub, env, keepEnv, stdio }) =>
  spawnSyncCmd(inv.cmd, [...inv.args, ...argsList], {
    ...fastlaneSpawnOptions({ cwd, scrub }),
    ...(env ? { env } : {}),
    ...(keepEnv ? { keepEnv } : {}),
    ...(stdio ? { stdio } : {}),
  });

export const fastlaneSpawnOptions = ({ cwd, scrub }) => ({
  stdio: "inherit",
  cwd,
  scrub,
  keepEnv: FASTLANE_KEEP,
  legacyNames: true,
});

export function parseArgs(argv, cwd = process.cwd()) {
  // TWO roots: in a gameDir layout the fastlane tree (<repo>/Game/fastlane) and the Gemfile that pins
  // fastlane live apart, so one `--project` either ran `bundle exec` on a stale Gemfile or blocked on
  // every listing item. Each root has its own flag; both DEFAULT to `--project`.
  const a = {
    cmd: null,
    project: cwd,
    metadataRoot: null,
    toolchainRoot: null,
    store: null,
    flow: "update",
    track: "internal",
    rollout: null,
    dryRun: false,
    submit: false,
    testflight: false,
    out: null,
    artifact: null,
    versionCode: null,
    // OPT-IN, and off by default: a push carries the listing tree (metadata, images, screenshots,
    // changelogs) only when the caller asked for it in so many words. See metadataSkipArgs.
    publishMetadata: false,
    bad: [], // what no command takes: optionRefusal (lib/release-args.mjs) refuses it
    releaseNotesOnly: false, // changelogs ONLY, for --version-code N (store-notes-only.mjs)
  };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    const val = () => {
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) return argv[++i];
      if (next === "") i++;
      a.bad.push(v);
      return "";
    };
    const dir = () => path.resolve(cwd, val());
    if (v === "--project") a.project = dir();
    else if (v === "--metadata-root") a.metadataRoot = dir();
    else if (v === "--toolchain-root") a.toolchainRoot = dir();
    else if (v === "--store") a.store = val();
    else if (v === "--release" || v === "--flow") a.flow = val();
    else if (v === "--track") {
      a.track = val();
      a.trackGiven = true;
    } else if (v === "--rollout") a.rollout = Number(val());
    else if (v === "--out") a.out = dir();
    else if (v === "--artifact") a.artifact = dir();
    else if (v === "--version-code" || v === "--version_code") a.versionCode = val();
    else if (v === "--publish-metadata" || v === "--publish_metadata") a.publishMetadata = true;
    else if (v === "--release-notes-only") a.releaseNotesOnly = true;
    else if (v === "--from-track") a.fromTrack = val();
    else if (v === "--app-version") a.appVersion = val();
    else if (v === "--skip-screenshots") a.skipScreenshots = true;
    else if (v === "--overwrite-screenshots") a.overwriteScreenshots = true;
    else if (v === "--dry-run") a.dryRun = true;
    else if (v === "--submit") a.submit = true;
    else if (v === "--testflight") a.testflight = true;
    // Release approval commands (lib/release-commands.mjs): reconcile, lane-approval, lane-outcome.
    else if (
      [
        "--manifest",
        "--observed",
        "--lane",
        "--key",
        "--exit",
        "--request",
        "--build",
        "--pid",
      ].includes(v)
    )
      a[v.slice(2)] = val();
    // lane-approval's material lane parameters (lib/release-manifest.mjs binds each one).
    else if (["--screenshots", "--locale", "--groups"].includes(v)) a[v.slice(2)] = val();
    else if (v === "--changelog-sha256") a.changelogSha256 = val();
    else if (v === "--external") a.external = true;
    else if (v === "--private-home") a.privateHome = val();
    else if (v === "--sends-copy") a.sendsCopy = true;
    else if (!v.startsWith("-") && !a.cmd) a.cmd = v;
    else a.bad.push(v);
  }
  if (!FLOWS.includes(a.flow)) {
    a.bad.push(`--release ${a.flow}`);
    a.flow = "update";
  }
  // Default both roots to --project — the single-root layout is unchanged.
  a.metadataRoot = a.metadataRoot ?? a.project;
  a.toolchainRoot = a.toolchainRoot ?? a.project;
  return a;
}

// ---- tool + credential probes ----------------------------------------------
// `fastlane --version` takes ~21.6s on a cold Windows box, so the old hard-coded 15s timeout reported
// `fastlane_missing` for a fastlane that was installed and working — a false blocker on the slowest
// boxes, which are exactly the ones that need the preflight. Default raised to 60s and made
// configurable; a probe timing out is still an honest "not usable here".
export const TOOL_PROBE_TIMEOUT_MS =
  Number(process.env.STORE_DEPLOY_TOOL_TIMEOUT_MS) > 0
    ? Number(process.env.STORE_DEPLOY_TOOL_TIMEOUT_MS)
    : 60000;

export function toolProbe(cmd, args, { cwd, env, scrub } = {}) {
  try {
    const r = spawnSyncCmd(cmd, args, {
      encoding: "utf8",
      timeout: TOOL_PROBE_TIMEOUT_MS,
      ...(cwd ? { cwd } : {}),
      ...(env ? { env } : {}),
      scrub,
    });
    return { ok: r.status === 0, out: (r.stdout || r.stderr || "").trim().split("\n")[0] };
  } catch {
    return { ok: false, out: "" };
  }
}
const defaultRunner = (cmd, args) => toolProbe(cmd, args);

// Impure only in the injected runner; returns the shape the CLI + tests reason over. PATH-based
// resolution without a shell (lib/env-child.mjs spawnSyncCmd), never from the current directory.
export function detectTool(runner = defaultRunner) {
  const ruby = runner("ruby", ["--version"]);
  const bundler = runner("bundle", ["--version"]);
  const fastlane = runner("fastlane", ["--version"]);
  return {
    ruby: ruby.ok,
    rubyVersion: ruby.ok ? ruby.out : null,
    bundler: bundler.ok,
    bundlerVersion: bundler.ok ? bundler.out : null,
    fastlane: fastlane.ok,
    fastlaneVersion: fastlane.ok ? fastlane.out : null,
  };
}

// Pure: classify readiness to actually drive fastlane. reason is machine-readable for graceful degrade.
export function toolStatus({ ruby, fastlane }) {
  if (!ruby) return { ok: false, reason: "ruby_missing" };
  if (!fastlane) return { ok: false, reason: "fastlane_missing" };
  return { ok: true, reason: null };
}

// Pure: how to invoke fastlane. Prefer `bundle exec fastlane` when the project pins a Gemfile (so the
// LOCKED gem versions run, not whatever happens to be on PATH); a Gemfile with no Bundler is a hard,
// clearly-messaged stop (bare fastlane would silently ignore the pins); no Gemfile ⇒ bare `fastlane`
// (backward-compatible with projects scaffolded before the Gemfile guardrail). Platform-agnostic.
export function fastlaneInvocation({ bundler, gemfileExists }) {
  if (gemfileExists)
    return bundler
      ? { mode: "bundle-exec", cmd: "bundle", args: ["exec", "fastlane"] }
      : { mode: "bundler_missing", cmd: null, args: [] };
  return { mode: "bare", cmd: "fastlane", args: [] };
}

// Pure: is the toolchain ready to drive fastlane for the chosen invocation? bundle-exec needs ruby +
// bundler (fastlane resolves from the Gemfile bundle, so it need NOT be on PATH); bare needs ruby +
// fastlane on PATH. reason is machine-readable (ruby_missing | bundler_missing | fastlane_missing).
export function uploadToolStatus(tool, invocation) {
  if (!tool.ruby) return { ok: false, reason: "ruby_missing" };
  if (invocation.mode === "bundler_missing") return { ok: false, reason: "bundler_missing" };
  if (invocation.mode === "bare" && !tool.fastlane)
    return { ok: false, reason: "fastlane_missing" };
  return { ok: true, reason: null };
}

// Pure: which required auth env vars are absent (or point at a non-existent key file). PATH-typed vars
// (JSON service account, .p8 key) are checked for existence; the rest just need a value.
export function credentialBlockers(spec, env, existsFn = existsSync) {
  const missing = [];
  for (const k of spec.auth.requiredEnv) {
    const val = env[k];
    if (!val) {
      missing.push(k);
      continue;
    }
    if (/(_JSON|_P8)$/.test(k) && !existsFn(val)) missing.push(`${k} (file not found: ${val})`);
  }
  return missing;
}

// ---- disk gather for validate (impure, absent-tolerant) --------------------
function listLocaleDirs(root) {
  if (!existsSync(root)) return [];
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

function imageInfo(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  const info = { name: path.basename(file), ext, path: file };
  if (ext === "png") {
    try {
      const p = pngInfo(readFileSync(file));
      if (p) {
        info.width = p.width;
        info.height = p.height;
        info.alpha = p.alpha;
      }
    } catch {
      /* unreadable */
    }
  }
  return info;
}

function readImageDir(dir) {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .filter((f) => /\.(png|jpe?g)$/i.test(f))
      .map((f) => imageInfo(path.join(dir, f)));
  } catch {
    return [];
  }
}

// Gather the `present` shape store-spec.evaluateChecklist consumes, from a project's fastlane/ layout.
export function gatherPresent(spec, projectDir) {
  const metaRoot = path.join(projectDir, spec.metadataDir);
  const locales = listLocaleDirs(metaRoot);
  const fields = {};
  for (const f of spec.fields) {
    for (const loc of locales) {
      const dir = path.join(metaRoot, loc);
      let text = null;
      if (f.isDir) {
        const d = path.join(dir, f.file);
        if (existsSync(d)) {
          try {
            const first = readdirSync(d).find((x) => x.endsWith(".txt"));
            if (first) text = readFileSync(path.join(d, first), "utf8");
          } catch {
            /* ignore */
          }
        }
      } else {
        const fp = path.join(dir, f.file);
        if (existsSync(fp)) {
          try {
            text = readFileSync(fp, "utf8");
          } catch {
            /* ignore */
          }
        }
      }
      if (text != null) {
        if (!fields[f.key]) fields[f.key] = { locales: {} };
        fields[f.key].locales[loc] = {
          ...checkTextField(text, f.maxChars),
          text,
        };
      }
    }
  }
  const assets = {};
  const shotRoot = path.join(projectDir, spec.screenshotsDir);
  for (const a of spec.assets) {
    if (a.inBinary) {
      assets[a.key] = [];
      continue;
    }
    const found = [];
    // Play: images live under metadata/android/<locale>/images/...  Apple: screenshots/<locale>/...
    const roots =
      spec.store === "play"
        ? locales.map((l) => path.join(metaRoot, l))
        : listLocaleDirs(shotRoot).map((l) => path.join(shotRoot, l));
    for (const r of roots) {
      if (a.dir) found.push(...readImageDir(path.join(r, a.dir)));
      else if (a.file) {
        const fp = path.join(r, a.file);
        if (existsSync(fp)) found.push(imageInfo(fp));
      } else found.push(...readImageDir(r));
    }
    assets[a.key] = found;
  }
  const appLevel = APP_LEVEL_FILES.filter((f) => existsSync(path.join(metaRoot, f)));
  return { fields, assets, appLevel };
}

// ---- init scaffold (idempotent) --------------------------------------------
// Pins the fastlane toolchain so store uploads are reproducible across machines/OSes. Fastlane is
// pinned to 2.227.0 (a recent stable at authoring time — bump deliberately); the project commits the
// resulting Gemfile.lock, which is the EXACT-build source of truth. store-deploy runs `bundle exec
// fastlane` against it. iOS forces Ruby+Fastlane anyway, so Play rides the same one runtime.
export function gemfileContent() {
  return (
    `# Gemfile — pins the Fastlane toolchain for reproducible store uploads (store-deploy.mjs).\n` +
    `# Generated by store-deploy.mjs init. Safe to edit. Commit this AND the generated Gemfile.lock.\n` +
    `# One-time: install Ruby + Bundler, then \`bundle install\` (see _store-deployment.md for per-OS setup).\n` +
    `source "https://rubygems.org"\n\n` +
    `gem "fastlane", "2.227.0"\n`
  );
}

export function appfileContent(store, env = {}) {
  if (store === "play")
    return (
      `# Fastlane Appfile (Google Play) — generated by store-deploy.mjs init. Safe to edit.\n` +
      `json_key_file(ENV["GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"])\n` +
      `package_name(ENV["GOOGLE_PLAY_PACKAGE_NAME"] || "${env.GOOGLE_PLAY_PACKAGE_NAME ?? "dev.playdreams.game"}")\n`
    );
  return (
    `# Fastlane Appfile (Apple App Store) — generated by store-deploy.mjs init. Safe to edit.\n` +
    `app_identifier(ENV["APPLE_APP_BUNDLE_ID"] || "${env.APPLE_APP_BUNDLE_ID ?? "dev.playdreams.game"}")\n` +
    `# ASC API key resolved from APPLE_ASC_KEY_ID / APPLE_ASC_ISSUER_ID / APPLE_ASC_KEY_P8 at lane runtime.\n`
  );
}

// The four `supply` switches that decide whether a push carries the LISTING as well as the binary.
// Play listing text and images are APP-LEVEL, not per-track, so with these unset an internal-track
// AAB upload republishes the whole local fastlane tree straight onto the PRODUCTION listing. That is
// not hypothetical: it happened, silently, and cost a listing that could only be partly reconstructed
// from git history. Default TRUE everywhere; flipped to false only on an explicit opt-in.
export const SUPPLY_METADATA_SKIPS = [
  "skip_upload_metadata",
  "skip_upload_images",
  "skip_upload_screenshots",
  "skip_upload_changelogs",
];

// A `fastlane/Supplyfile` — read by the `supply` CLI when a human runs it by hand (`upload` runs in a
// folder without one). The generated Fastfile below sets the same flags inline
// because the `upload_to_play_store` ACTION does not read config files; belt and braces, on purpose.
export function supplyfileContent() {
  return (
    `# Fastlane Supplyfile — generated by store-deploy.mjs init. Safe to edit.\n` +
    `#\n` +
    `# SAFE BY DEFAULT: a binary upload must never republish the listing. Play listing text and images\n` +
    `# are APP-LEVEL (not per-track), so an internal-track AAB upload with these unset pushes whatever\n` +
    `# happens to be in this fastlane tree onto the PRODUCTION listing.\n` +
    `#\n` +
    `# To publish the listing ON PURPOSE, do NOT edit these to false — run the opt-in path:\n` +
    `#   node .playdreams/scripts/store-deploy.mjs upload --store play --publish-metadata …\n` +
    `#   (or: bundle exec fastlane publish_listing — it asks for the person's typed approval)\n` +
    `# which snapshots the listing tree and records the push in the publish ledger first.\n` +
    SUPPLY_METADATA_SKIPS.map((f) => `${f}(true)\n`).join("")
  );
}

// Apple's lanes (listing, screenshots, TestFlight) live in store-deploy-fastfile-ios.mjs.
export function fastfileContent(store) {
  const head =
    `# Fastlane Fastfile - generated by store-deploy.mjs init. Safe to edit.\n` +
    `#\n` +
    `# TWO LANES, and the split is the safety property:\n` +
    `#   deploy          - BINARY ONLY. Never touches listing text, images, screenshots or changelogs.\n` +
    `#   publish_listing - the listing push, opt-in.\n` +
    `# Both run only on the person's typed approval of a manifest of exactly that push\n` +
    `# (store-deploy.mjs lane-approval prints the id and how to approve it).\n` +
    `# Play listing copy is app-level, so a binary upload that carries metadata changes the PRODUCTION\n` +
    `# listing no matter which track it targets.\n`;
  if (store === "play") {
    const skips = SUPPLY_METADATA_SKIPS.map((f) => `      ${f}: true`).join(",\n");
    const publishes = SUPPLY_METADATA_SKIPS.map((f) => `      ${f}: false`).join(",\n");
    return (
      head +
      `require "json"\nrequire "digest"\n\nROOT = File.expand_path("..", __dir__)\n\n` +
      releaseApprovalRuby("play") +
      `\n# Nothing here promotes a release. This option has no value for that, so its variable goes.\n` +
      `ENV.delete("SUPPLY_TRACK_PROMOTE_TO")\n` +
      `\nplatform :android do\n` +
      `  desc "MODE: binary only - upload an AAB to a Play track (staged rollout). No listing changes."\n` +
      `  lane :deploy do |o|\n` +
      `    # The four skips are set INLINE: the upload_to_play_store action does not read Supplyfile.\n` +
      `    # ONE absolute aab path, hashed for the approval; supply gets the copy of exactly that file.\n` +
      `    UI.user_error!("aab: is required (the approval covers exactly that file)") if o[:aab].to_s.empty?\n` +
      `    aab = File.expand_path(o[:aab].to_s, ROOT)\n` +
      `    UI.user_error!("aab: #{aab} is not a file") unless File.file?(aab)\n` +
      `    extra = ["--track", (o[:track] || "internal").to_s, "--artifact", aab] + ${rubyArgs([
        ["--rollout", "o[:rollout]"],
      ])}\n` +
      `    pd_with_release(:deploy, extra) do |approved|\n` +
      `      # Stated here, an option wins over a fastlane variable and a settings file.\n` +
      `      supply(\n` +
      `        track: o[:track] || "internal",\n` +
      `        aab: approved,\n` +
      `        package_name: pd_app,\n` +
      `        json_key: pd_play_key,\n` +
      `        release_status: "completed",\n` +
      `        track_promote_release_status: "completed",\n` +
      `        metadata_path: File.join(ROOT, "fastlane/metadata/android"),\n` +
      `        skip_upload_apk: true,\n` +
      `        skip_upload_aab: false,\n` +
      `        rollout: o[:rollout].to_s.empty? ? "1" : o[:rollout].to_s,\n` +
      `${skips.replaceAll("      ", "        ")}\n` +
      `      )\n` +
      `    end\n` +
      `  end\n\n` +
      `  desc "MODE: listing publish - pushes metadata/images/screenshots/changelogs. Needs the person's typed approval."\n` +
      `  lane :publish_listing do |o|\n` +
      `    # Preferred: store-deploy.mjs upload --publish-metadata, which also snapshots the listing first.\n` +
      `    pd_with_release(:publish_listing, ["--track", (o[:track] || "internal").to_s]) do\n` +
      `      supply(\n` +
      `        track: o[:track] || "internal",\n` +
      `        package_name: pd_app,\n` +
      `        json_key: pd_play_key,\n` +
      `        release_status: "completed",\n` +
      `        track_promote_release_status: "completed",\n` +
      `        metadata_path: File.join(ROOT, "fastlane/metadata/android"),\n` +
      `        skip_upload_apk: true,\n` +
      `        skip_upload_aab: true,\n` +
      `${publishes.replaceAll("      ", "        ")}\n` +
      `      )\n` +
      `    end\n` +
      `  end\n` +
      `end\n`
    );
  }
  return iosFastfileContent();
}

// Pure: the file/dir scaffold a store's fastlane config needs. Applied idempotently by the CLI.
export function scaffoldPlan(spec) {
  const store = spec.store;
  const dirs = [spec.metadataDir, `${spec.metadataDir}/en-US`];
  if (spec.screenshotsDir && spec.screenshotsDir !== spec.metadataDir)
    dirs.push(spec.screenshotsDir, `${spec.screenshotsDir}/en-US`);
  const files = [
    { path: "Gemfile", content: gemfileContent() },
    { path: "fastlane/Appfile", content: appfileContent(store) },
    { path: "fastlane/Fastfile", content: fastfileContent(store) },
  ];
  // Play only: a hand-run `supply` reads the Supplyfile.
  // `deliver` has no equivalent worth generating — its skips are set inline on every invocation.
  if (store === "play") files.push({ path: "fastlane/Supplyfile", content: supplyfileContent() });
  return { dirs, files };
}

// ---- upload command builder (pure) -----------------------------------------
// The metadata switches, ALWAYS emitted and ALWAYS explicit — in both directions. Explicit `true` is
// the safe default (a binary upload carries no listing); explicit `false` is what an opt-in publish
// needs.
//
// `skip_upload_changelogs: true` is safe on both routes here because both name a version: a binary
// upload passes --aab (supply reads its versionCode) and a promotion passes --version_code. The
// documented "Could not find release for version code ''" failure is the metadata-ONLY case, which
// this tool does not drive through supply (see _store-deployment.md § Play + fastlane operational facts).
function metadataSkipArgs(publishMetadata) {
  return SUPPLY_METADATA_SKIPS.flatMap((f) => [`--${f}`, publishMetadata ? "false" : "true"]);
}

// The listing folders that the approval was hashed from.
const metadataPathArgs = (opts) => [
  ...(opts.metadataPath ? ["--metadata_path", opts.metadataPath] : []),
  ...(opts.screenshotsPath ? ["--screenshots_path", opts.screenshotsPath] : []),
];

export function uploadArgs(store, opts = {}) {
  if (store === "play") {
    if (opts.releaseNotesOnly) return [...notesOnlyArgs(opts), ...metadataPathArgs(opts)];
    // Promote-by-versionCode: references an already-uploaded, already-verified versionCode and promotes
    // it into the target track — NO --aab, no binary re-upload (see D4). fastlane supply resolves the
    // release carrying that version_code and moves it to --track_promote_to.
    if (opts.promoteToTrack && opts.versionCode != null) {
      const args = [
        "supply",
        "--package_name",
        opts.packageName ?? "",
        // Without it supply looks for the build in production.
        ...["--track", opts.fromTrack ?? "internal"],
        ...[
          "--track_promote_to",
          opts.promoteToTrack,
          "--track_promote_release_status",
          "completed",
        ],
        "--version_code",
        String(opts.versionCode),
        // supply uploads any *.apk or *.aab that lies in the folder unless it is told not to.
        ...["--skip_upload_apk", "true", "--skip_upload_aab", "true"],
      ];
      // 1 is everyone, which is also what supply does without a rollout.
      args.push("--rollout", String(opts.rollout ?? 1), ...metadataPathArgs(opts));
      args.push(...metadataSkipArgs(opts.publishMetadata));
      if (opts.serviceAccountJson) args.push("--json_key", opts.serviceAccountJson);
      if (opts.dryRun) args.push("--validate_only", "true");
      return args;
    }
    const args = [
      "supply",
      "--package_name",
      opts.packageName ?? "",
      "--track",
      opts.track ?? "internal",
    ];
    if (opts.aab) args.push("--aab", opts.aab, "--skip_upload_apk", "true");
    args.push("--release_status", "completed", "--rollout", String(opts.rollout ?? 1));
    args.push(...metadataPathArgs(opts), ...metadataSkipArgs(opts.publishMetadata));
    if (opts.serviceAccountJson) args.push("--json_key", opts.serviceAccountJson);
    if (opts.dryRun) args.push("--validate_only", "true");
    return args;
  }
  // Apple: `deliver` republishes metadata + screenshots by default too — same defect class, same
  // default, explicit both ways. An overwrite DELETES Apple's copies: only on a push carrying shots.
  const args = ["deliver", "--app_identifier", opts.bundleId ?? "", "--force", "true"];
  // With an API key, deliver stops when its own check before a release looks at purchases.
  args.push("--precheck_include_in_app_purchases", "false");
  const skip = opts.publishMetadata ? "false" : "true";
  const shots = opts.publishMetadata && !opts.skipScreenshots;
  args.push("--skip_metadata", skip, "--skip_screenshots", shots ? "false" : "true");
  args.push("--overwrite_screenshots", shots && opts.overwriteScreenshots ? "true" : "false");
  args.push(...metadataPathArgs(opts));
  // A TestFlight build leaves the version on the App Store page alone.
  if (opts.testflight) args.push("--skip_app_version_update", "true");
  // deliver sends any *.ipa that lies in the folder unless it is told which one, or none.
  args.push(...(opts.ipa ? ["--ipa", opts.ipa] : ["--skip_binary_upload", "true"]));
  if (opts.appVersion) args.push("--app_version", String(opts.appVersion));
  if (opts.dryRun) args.push("--verify_only", "true");
  args.push("--submit_for_review", opts.submit ? "true" : "false");
  if (opts.submit && !opts.ipa && opts.buildNumber)
    args.push("--build_number", String(opts.buildNumber));
  return args;
}

// ---- release-verify gate (fail-closed, Play Android) ------------------------
// Pure: normalize a Play/CLI track name into the verifier's track CLASS (internal | closed | open |
// production). Play's native testing tracks map onto the class model the release-verify gate reasons
// over (alpha ⇒ closed, beta ⇒ open); an unknown/custom named track is treated as `closed` — the most
// conservative non-internal class (still demands Tier 3), never silently downgraded to internal.
export function verifyTrackClass(track) {
  const t = String(track ?? "").toLowerCase();
  if (t === "internal") return "internal";
  if (t === "production" || t === "prod") return "production";
  if (t === "beta" || t === "open") return "open";
  if (t === "alpha" || t === "closed") return "closed";
  return "closed";
}

// Pure over its inputs: find the latest ledger record for a versionCode (promotion references a
// versionCode, not a file).
// The fail-closed store gate for cmdUpload. Resolves the two legitimate Play routes and BLOCKS unless
// the release-verify record corroborates the exact artifact/versionCode for the target track class:
//   - binary upload  → requires --artifact (.aab/.apk), sets opts.aab, and verifyForUpload re-hashes
//                       that exact file at check time; production demands full Tier 0+1+3 + device signal.
//   - promotion      → NO --artifact; references a versionCode (closed|open|production only) and requires
//                       a passing, hash+version-bound record for it (re-verified against the target class).
// EVERY route that ships a binary additionally passes the artifact-bound placeholder/provenance gate
// (placeholder-verify.mjs) — including non-Play: the historical "Non-Play stores pass through (iOS
// deferred)" hole is closed for any call that carries an artifact (an App Store submission evaluates
// as production; --testflight evaluates as internal and warns). A metadata-only non-Play call (no
// artifact) still passes through — it ships no binary, so there is nothing to gate. Impure only via
// the injected verifyFn / readRecordsFn / existsFn / placeholderFn so it is unit-testable.
// Stamp a LIVE placeholder verdict against the artifact it was taken on, so the release policy is
// grading a gate that was actually run for the target track. Best-effort by design: a ledger write
// that fails must not turn a shippable artifact into an unshippable one — the policy will simply
// fall back to whatever record exists and block if that is not strict enough.
function stampPlaceholder(recordFn, artifactHash, ph, trackClass, root) {
  if (!recordFn || !artifactHash) return;
  try {
    recordFn(
      {
        artifactHash,
        ok: ph.ok,
        binding: ph.binding,
        evaluatedTrack: trackClass,
        counts: ph.counts,
        blocking: (ph.items ?? []).map((i) => ({
          digest: i.digest,
          path: i.path,
          reason: i.reason,
        })),
      },
      // The ledger the verifier is about to read lives under the PROJECT root, not the harness root.
      root ? { root } : {},
    );
  } catch {
    /* the policy re-reads the ledger and blocks on its own if this could not be written */
  }
}

// Which platform's artifact is this? Pure, and deliberately extension-only — the point is to tell an
// operator WHY they are blocked, not to decide anything about the bytes.
export function artifactKind(p) {
  const m = /\.(aab|apk|ipa)$/i.exec(String(p ?? ""));
  return m ? m[1].toLowerCase() : null;
}

// The one line an operator blocked on an iOS binary needs. The release-policy requirement table
// (manifestGate / packageAudit / launchSmoke / Tier 3) is Android-shaped and NO harness tool records
// any of those tiers for an `.ipa`, so an iOS BINARY upload through this orchestrator is blocked by
// construction rather than by a missing checkbox. Without this note the refusal reads as an Android
// error about an iOS file and the operator hunts for a record that no tool can write.
export function iosUploadNote(artifact) {
  if (artifactKind(artifact) !== "ipa") return "";
  return (
    " | iOS: no harness tool records the Android-shaped release tiers for an .ipa, so an iOS BINARY" +
    " upload through store-deploy blocks by construction. Ship iOS through the scaffolded TestFlight" +
    " workflow (ios-ci-init.mjs), whose in-job Tier 0 (verify-ipa.mjs) is fail-closed. store-deploy" +
    " still owns the Apple LISTING/metadata, which needs no --artifact. See _ios-export.md."
  );
}

export function resolveUploadPlan({
  store,
  track,
  artifact = null,
  versionCode = null,
  fromTrack = null,
  testflight = false,
  submit = false,
  root,
  env = {},
  existsFn = existsSync,
  verifyFn = verifyForUpload,
  readRecordsFn = readRecords,
  placeholderFn = placeholderVerdict,
  recordPlaceholderFn = recordPlaceholderGate,
}) {
  // First, and for every route below: upload, promotion and Apple.
  // The records of the version are chosen once: what is checked here is what a promotion acts on.
  const packageName = store === "play" ? env.GOOGLE_PLAY_PACKAGE_NAME : env.APPLE_APP_BUNDLE_ID;
  const records = readRecordsFn(root) ?? [];
  const version = recordsOfVersion(records, { versionCode, packageName, store });
  const jsGame = jsUploadRefusal({ file: artifact, version, records });
  if (jsGame) {
    const mode = store !== "play" ? "apple" : artifact ? "upload" : "promote";
    return { mode, ok: false, status: "js_game", reason: jsGame };
  }
  if (store !== "play") {
    if (artifact) {
      const appleClass = testflight && !submit ? "internal" : "production";
      const iosNote = iosUploadNote(artifact);
      const ph = placeholderFn({
        artifactPath: artifact,
        projectRoot: root,
        trackClass: appleClass,
      });
      if (!ph.ok)
        return {
          mode: "apple",
          ok: false,
          status: "placeholder_blocked",
          reason: `${ph.reason}${iosNote}`,
          placeholder: ph,
        };
      // The SAME evaluator, on the same record shape (which is platform-abstract by design —
      // artifactKind "ipa", installSource "testflight"). The old pass-through meant a non-Play
      // binary shipped on the placeholder gate alone; a production App Store submission with no
      // conformance, no device-perf and no Layer-D verdict is exactly the hole finding #1 names,
      // and it does not stop being one because the store is Apple. iOS must write its release-verify
      // record like Android does; until it does, a production submission blocks.
      const v = verifyFn({
        artifactPath: artifact,
        store,
        track: appleClass,
        root,
        stage: "upload",
      });
      if (!v.ok)
        return {
          mode: "apple",
          ok: false,
          status: "unverified",
          reason: `${v.reason}${iosNote}`,
          record: v.record,
          placeholder: ph,
        };
      return {
        mode: "apple",
        ok: true,
        status: null,
        opts: { bundleId: env.APPLE_APP_BUNDLE_ID, ipa: artifact },
        verify: v,
        placeholder: ph,
      };
    }
    return { mode: "apple", ok: true, status: null, opts: { bundleId: env.APPLE_APP_BUNDLE_ID } };
  }
  const cls = verifyTrackClass(track);
  const baseOpts = {
    packageName: env.GOOGLE_PLAY_PACKAGE_NAME,
    serviceAccountJson: env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
    track,
  };

  // Promotion: no binary, a versionCode, a non-internal target track.
  if (!artifact && versionCode != null) {
    if (cls === "internal")
      return {
        mode: "promote",
        ok: false,
        status: "promote_bad_track",
        reason: "promotion targets a closed|open|production track, not internal",
      };
    const ledger = readLedger(ledgerRootFor(root));
    const chosen = promotionRecord(version, { versionCode, packageName, ledger });
    const { record: rec, notice, ...no } = chosen;
    if (!rec) return { mode: "promote", ok: false, ...no };
    // Placeholder gate resolves THROUGH the recorded artifact (a promotion carries no binary): the
    // record's artifactPath is re-read and its packed digests re-evaluated for the TARGET track.
    // It runs BEFORE verification and its verdict is stamped, so the release policy grades a gate
    // taken under the target track's own policy rather than whatever class the export happened to
    // use — a warn-level internal verdict can never stand in for a production one.
    const ph = placeholderFn({
      artifactPath: rec.artifactPath,
      projectRoot: root,
      trackClass: cls,
    });
    if (!ph.ok)
      return {
        mode: "promote",
        ok: false,
        status: "placeholder_blocked",
        reason: ph.reason,
        placeholder: ph,
      };
    stampPlaceholder(recordPlaceholderFn, rec.artifactHash, ph, cls, root);
    const v = verifyFn({
      artifactPath: rec.artifactPath,
      store,
      track: cls,
      root,
      stage: "promote",
    });
    if (!v.ok)
      return {
        mode: "promote",
        ok: false,
        status: "verification_failed",
        reason: v.reason,
        record: v.record,
      };
    return {
      mode: "promote",
      ok: true,
      status: null,
      notice,
      versionCode: Number(versionCode),
      opts: {
        ...{ ...baseOpts, versionCode: Number(versionCode), promoteToTrack: track },
        // Where the build is now: the last recorded track, else where a build goes first.
        fromTrack:
          fromTrack ?? landedTracks(ledger, Number(versionCode), "play").at(-1) ?? "internal",
      },
      verify: v,
      placeholder: ph,
    };
  }

  // Binary upload: --artifact required, must exist + be .aab/.apk, and carry a passing (re-hashed) record.
  if (!artifact)
    return {
      mode: "upload",
      ok: false,
      status: "artifact_required",
      reason:
        "a Play binary upload requires --artifact <path-to .aab/.apk> (or --version-code to promote)",
    };
  const isFolder = statSync(artifact, { throwIfNoEntry: false })?.isDirectory();
  if (isFolder || !existsFn(artifact))
    return {
      mode: "upload",
      ok: false,
      status: "artifact_missing",
      reason: `artifact ${isFolder ? "is a folder, not a file" : "not found"}: ${artifact}`,
    };
  if (!/\.(aab|apk)$/i.test(artifact))
    return {
      mode: "upload",
      ok: false,
      status: "artifact_bad_ext",
      reason: `artifact must be a Play binary (.aab or .apk): ${artifact}`,
    };
  // Artifact-bound placeholder/provenance gate FIRST (production BLOCKS on provisional/unknown art;
  // internal/closed/open pass with the warning attached — plan v2 §7.1.7), and its verdict is
  // stamped against this exact artifact so the release policy can require a gate evaluated under the
  // TARGET track's policy rather than trusting whatever class the export used.
  const ph = placeholderFn({ artifactPath: artifact, projectRoot: root, trackClass: cls });
  if (!ph.ok)
    return {
      mode: "upload",
      ok: false,
      status: "placeholder_blocked",
      reason: ph.reason,
      placeholder: ph,
    };
  let artifactHash = null;
  try {
    artifactHash = sha256File(artifact);
  } catch {
    artifactHash = null;
  }
  stampPlaceholder(recordPlaceholderFn, artifactHash, ph, cls, root);
  const v = verifyFn({ artifactPath: artifact, store, track: cls, root, stage: "upload" });
  if (!v.ok)
    return { mode: "upload", ok: false, status: "unverified", reason: v.reason, record: v.record };
  return {
    mode: "upload",
    ok: true,
    status: null,
    opts: { ...baseOpts, aab: artifact },
    verify: v,
    placeholder: ph,
  };
}

// The runtime-launch checklist status derived from an upload plan (so cmdUpload's internal `validate`
// reflects the same fail-closed verdict as the gate).
function uploadPlanToRuntimeLaunch(plan) {
  if (!plan || plan.mode === "apple") return null;
  if (plan.ok) return { status: "ok", detail: plan.verify?.reason ?? "release-verify passed" };
  const hardFail = plan.status === "unverified" || plan.status === "verification_failed";
  return {
    status: hardFail ? "fail" : "missing",
    detail: plan.reason ?? "release-verify not satisfied",
  };
}

// Impure: the verification verdict for a bundled/validated binary. Returns null only when NO binary
// is in scope (a listing-only bundle/validate) — nothing shipped, nothing to gate. With a binary:
//   - Play: the fail-closed release-verify verifier (Tier 0/1/3) AND the placeholder gate; both must
//     pass, and the combined reason names whichever blocked.
//   - non-Play (was a pass-through — iOS deferred): the placeholder gate alone, evaluated for the
//     target track class, so the manual-bundle and browser-assisted tiers can no longer package an
//     unapproved artifact silently.
export function computeBundleVerification({
  store,
  track,
  artifact,
  project,
  stage = "bundle",
  hashFn = sha256File,
  verifyFn = verifyForUpload,
  placeholderFn = placeholderVerdict,
  recordPlaceholderFn = recordPlaceholderGate,
}) {
  if (!artifact) return null;
  const cls = verifyTrackClass(track);
  let artifactHash = null;
  try {
    artifactHash = hashFn(artifact);
  } catch {
    artifactHash = null;
  }
  const ph = placeholderFn({ artifactPath: artifact, projectRoot: project, trackClass: cls });
  stampPlaceholder(recordPlaceholderFn, artifactHash, ph, cls, project);
  // The bundle/validate paths run the SAME evaluator as upload — a manual-bundle tier that skipped
  // conformance and device perf would just be the finding-#1 hole with an extra folder in front of
  // it. non-Play goes through it too (see resolveUploadPlan for why the iOS deferral is not a pass).
  const v = verifyFn({ artifactPath: artifact, store, track: cls, root: project, stage });
  if (store !== "play")
    return {
      ok: ph.ok && v.ok,
      reason: ph.ok ? v.reason : v.ok ? ph.reason : `${v.reason}; ${ph.reason}`,
      artifactHash,
      screenshotPath: null,
      placeholder: ph,
      verify: v,
    };
  const rec = v.record ?? null;
  const screenshotPath =
    rec?.humanVerifiedOnDevice?.screenshotPath ?? rec?.deviceEvidence?.screenshotPath ?? null;
  const ok = v.ok && ph.ok;
  const reason = ph.ok ? v.reason : v.ok ? ph.reason : `${v.reason}; ${ph.reason}`;
  return { ok, reason, artifactHash, screenshotPath, placeholder: ph };
}

// ---- CLI --------------------------------------------------------------------
function out(obj, code) {
  console.log(JSON.stringify(obj, null, 2));
  process.exit(code);
}

// Pure: which publish tiers are available for a store. Tier 1 (API/fastlane) needs the toolchain + creds;
// Tiers 2 (browser-assisted) and 3 (manual bundle) need NO API creds and are always available.
export function tierAvailability({ toolOk, credsMissing }) {
  const tier1 = toolOk && credsMissing.length === 0;
  const recommended = tier1 ? "tier1-api" : "tier2-browser";
  return {
    tier1: {
      available: tier1,
      needs: "fastlane + Ruby + service-account/ASC-API creds",
      blockers: tier1
        ? []
        : [...(toolOk ? [] : ["toolchain"]), ...(credsMissing.length ? ["credentials"] : [])],
    },
    tier2: { available: true, needs: "a Chrome logged into the store console (no API creds)" },
    tier3: { available: true, needs: "nothing — assembles a folder to upload by hand" },
    recommended,
  };
}

function cmdPreflight(args, env, scrub) {
  const tool = detectTool((c, a) => toolProbe(c, a, { scrub }));
  const ts = toolStatus(tool);
  const stores = args.store ? [args.store] : STORES;
  const perStore = {};
  const js = isJsProject([args.project, args.metadataRoot]);
  for (const s of stores) {
    if (js) {
      perStore[s] = { ownerUploads: true, tiers: JS_TIERS[s] };
      continue;
    }
    const spec = loadSpec(s);
    const credsMissing = credentialBlockers(spec, env);
    perStore[s] = {
      credentialsMissing: credsMissing,
      backbone: spec.backbone,
      auth: spec.auth.method,
      tiers: tierAvailability({ toolOk: ts.ok, credsMissing }),
    };
  }
  out(
    {
      cmd: "preflight",
      project: args.project,
      tool,
      toolStatus: ts,
      stores: perStore,
      ready: !js && ts.ok && stores.every((s) => perStore[s].credentialsMissing.length === 0),
      next: js
        ? [
            `${JS_UPLOAD_REFUSAL}. "bundle" makes the folder for it. Codex does not do it in the browser either. There is no iOS build`,
          ]
        : [
            ts.ok ? null : (UPLOAD_HINTS[ts.reason] ?? `fix the toolchain: ${ts.reason}`),
            ...stores
              .filter((s) => perStore[s].credentialsMissing.length)
              .map(
                (s) =>
                  `set ${perStore[s].credentialsMissing.join(", ")} in the project .env or its publisher file ` +
                  "(env-sync.mjs --explain shows where each comes from), or ship by Tier 2/3",
              ),
          ].filter(Boolean),
    },
    0,
  );
}

// Every feature the listing names must trace to the GDD (store-claims.mjs). validate, bundle and every
// upload that sends listing text run it. The GDD lives at the repo root, which in a gameDir layout may
// be any of the three roots.
export function listingClaimsItem(args, spec, present) {
  const gddRoot =
    [args.project, args.metadataRoot, args.toolchainRoot].find((r) =>
      existsSync(path.join(r, "docs", "GDD.md")),
    ) ?? args.project;
  return claimsItem({ spec, present, projectDir: gddRoot });
}

// Gameplay screenshots carry honest capture provenance (store-shot-provenance.mjs). Warns, never blocks.
const shotItem = (args, spec, present) =>
  shotProvenanceItem({ spec, present, project: args.metadataRoot });

// The upload-time claim gate. It protects listing copy, so it blocks only an upload that SENDS the
// listing (--publish-metadata, either store). Binary-only uploads, promotions, TestFlight and a
// release-notes-only push (changelogs, no description) send none. Returns the blocking result or null.
export function uploadClaimsBlock(args, spec, present) {
  if (!args.publishMetadata || args.releaseNotesOnly) return null;
  present ??= gatherPresent(spec, args.metadataRoot);
  const item = listingClaimsItem(args, spec, present);
  if (item.status !== "fail") return null;
  return {
    cmd: "upload",
    store: args.store,
    status: "claims_blocked",
    blocked: ["storeClaims"],
    unmatched: item.unmatched,
    detail: `${item.detail} — trace or remove each claim before upload (see unmatched[].fix)`,
  };
}

function cmdValidate(args) {
  if (!args.store)
    out(
      {
        cmd: "validate",
        error: "credentials",
        status: "store_required",
        detail: "--store play|apple is required",
      },
      1,
    );
  const spec = loadSpec(args.store);
  const present = gatherPresent(spec, args.metadataRoot);
  // Play carries the fail-closed runtime-launch gate: derive its verdict from a release-verify record
  // for the (optional) --artifact. Absent evidence ⇒ "missing" ⇒ validate exits 1 (D3).
  let runtimeLaunch = null;
  if (args.store === "play") {
    const artifact = args.artifact && existsSync(args.artifact) ? args.artifact : null;
    const verification = computeBundleVerification({
      store: "play",
      track: args.track,
      artifact,
      project: args.project,
      stage: "validate",
    });
    runtimeLaunch = runtimeLaunchStatus(spec, verification);
  }
  const result = evaluateChecklist({
    spec,
    flow: args.flow,
    present,
    runtimeLaunch,
    extraItems: [listingClaimsItem(args, spec, present), shotItem(args, spec, present)],
  });
  // Each blocked item names its next step; a missing listing item names the Dani skill for it.
  const fixes = listingFixes(result);
  out({ cmd: "validate", project: args.project, ...result, fixes }, result.summary.ready ? 0 : 1);
}

// bundle: assemble a publish-ready folder (Tier-2/3 shared foundation) from store-bundle's pure plan; this does only mkdir/copy/write. Absent artifact/images degrade to TODOs — never a crash.
function cmdBundle(args) {
  if (!args.store)
    out({ cmd: "bundle", status: "store_required", detail: "--store play|apple is required" }, 1);
  const spec = loadSpec(args.store);
  const artifact = args.artifact && existsSync(args.artifact) ? args.artifact : null;
  const present = gatherPresent(spec, args.metadataRoot);
  // Fail-closed release-verify verdict for the bundled binary (Play only). It drives the runtime-launch
  // checklist item, readyToUpload, and the loud NOT VERIFIED banner in CHECKLIST.md / bundle-report.json.
  const verification = computeBundleVerification({
    store: args.store,
    track: args.track,
    artifact,
    project: args.project,
  });
  const plan = buildBundlePlan({
    spec,
    flow: args.flow,
    present,
    artifact,
    verification,
    extraItems: [listingClaimsItem(args, spec, present), shotItem(args, spec, present)],
  });
  const usual = path.join(args.metadataRoot, "store-bundle", `${args.store}-${args.flow}`);
  const outDir = args.out || usual;
  const images = plan.slots.flatMap((s) => s.files.map((f) => f.path));
  const folder = {
    outDir,
    chosen: path.relative(usual, outDir) !== "",
    sources: [artifact, ...images].filter(Boolean).map((f) => path.resolve(f)),
  };
  // The report travels with the folder, so it names no folder of this computer.
  const shown = (v) => withoutPaths(v, [args.project, args.metadataRoot]);
  const refused = (e) => {
    if (!(e instanceof BundleFolderError)) throw e;
    out(
      {
        cmd: "bundle",
        status: "folder_refused",
        outDir,
        readyToUpload: false,
        detail: e.message,
      },
      1,
    );
  };
  const written = [];
  const write = (rel, content) => {
    const abs = path.join(outDir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    written.push(rel);
  };
  if (args.dryRun) {
    let found;
    try {
      found = readBundleFolder(folder);
    } catch (e) {
      refused(e);
    }
    out(
      {
        cmd: "bundle",
        store: args.store,
        flow: args.flow,
        dryRun: true,
        outDir,
        report: plan.report,
        wouldWrite: [
          "CHECKLIST.md",
          "COPY-PASTE.md",
          "bundle-report.json",
          "images/IMAGES-README.md",
          ...plan.listingFiles.map((f) => f.path),
        ],
        wouldRemove: found.mine,
        wouldMoveAside: found.other,
      },
      0,
    );
  }
  let kept;
  try {
    ({ kept } = emptyBundleFolder(folder));
    if (plan.binary.present)
      copyChecked({
        from: plan.binary.sourcePath,
        to: path.join(outDir, "binary", plan.binary.targetName),
        sha256: verification?.artifactHash,
      });
  } catch (e) {
    refused(e);
  }
  // binary/
  if (plan.binary.present) written.push(`binary/${plan.binary.targetName}`);
  else write("binary/BINARY-TODO.txt", plan.binary.todo);
  // listing/
  for (const f of plan.listingFiles) write(f.path, f.content);
  write("COPY-PASTE.md", plan.copyPaste);
  // images/ — one labeled subfolder per slot; copy provided files in, empty folder for a missing slot.
  for (const s of plan.slots) {
    if (!s.folder) continue;
    mkdirSync(path.join(outDir, s.folder), { recursive: true });
    for (const file of s.files) {
      if (file.path && existsSync(file.path)) {
        const dst = path.join(outDir, s.folder, file.name);
        copyFileSync(file.path, dst);
        written.push(`${s.folder}/${file.name}`);
      }
    }
  }
  write("images/IMAGES-README.md", plan.imagesReadme);
  write("CHECKLIST.md", shown(plan.checklist));
  const report = { ...shown(plan.report), files: listFiles(outDir, written) };
  write("bundle-report.json", JSON.stringify(report, null, 2) + "\n");
  out(
    {
      cmd: "bundle",
      store: args.store,
      flow: args.flow,
      outDir,
      ...(kept ? { movedAside: kept } : {}),
      artifact: plan.report.artifact,
      ready: plan.report.ready,
      readyToUpload: plan.report.readyToUpload,
      verification: plan.report.verification,
      blocked: plan.report.blocked,
      consoleStepsRemaining: plan.report.consoleStepsRemaining.map((c) => c.key),
      written,
    },
    0,
  );
}

// Which scaffolded files belong to the TOOLCHAIN root rather than the metadata root.
export function isToolchainFile(relPath) {
  return /^(Gemfile|Gemfile\.lock)$/.test(String(relPath ?? "").replace(/\\/g, "/"));
}

function cmdInit(args) {
  if (!args.store)
    out({ cmd: "init", status: "store_required", detail: "--store play|apple is required" }, 1);
  const spec = loadSpec(args.store);
  const plan = scaffoldPlan(spec);
  const created = [],
    skipped = [];
  for (const d of plan.dirs) {
    const abs = path.join(args.metadataRoot, d);
    if (existsSync(abs)) skipped.push(d);
    else {
      mkdirSync(abs, { recursive: true });
      created.push(d);
    }
  }
  for (const f of plan.files) {
    // The Gemfile pins the TOOLCHAIN, so it is scaffolded at the toolchain root; everything else in the
    // plan is the fastlane metadata tree. Same directory unless the roots were split.
    const abs = path.join(isToolchainFile(f.path) ? args.toolchainRoot : args.metadataRoot, f.path);
    if (existsSync(abs)) skipped.push(f.path);
    else {
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, f.content);
      created.push(f.path);
    }
  }
  out({ cmd: "init", store: args.store, project: args.project, created, skipped }, 0);
}

// Per-status hint for a blocked upload. Kept cross-platform: the detailed per-OS install steps live
// in _store-deployment.md and android-doctor's fastlane-toolchain report — the hint just points there.
const UPLOAD_HINTS = {
  ruby_missing:
    "install Ruby + Bundler + fastlane, then `bundle install` (per-OS setup in _store-deployment.md)",
  bundler_missing:
    "the Gemfile pins fastlane but Bundler is missing — `gem install bundler` then `bundle install`",
  fastlane_missing:
    "install fastlane (`gem install fastlane`, or add a Gemfile — `store-deploy init` — then `bundle install`)",
};

// A ledger row must never be the thing that fails an upload: an unreadable artifact is recorded with a
// null hash rather than throwing on the way to the spawn.
function safeHash(p) {
  try {
    return sha256File(p);
  } catch {
    return null;
  }
}

// BEFORE-PUSH SNAPSHOT + PUBLISH LEDGER — everything cmdUpload does between "the release-verify gate
// said yes" and the spawn, extracted so it is testable WITHOUT paying detectTool's toolchain probe
// (~41s on a Windows box with a real Ruby install).
//
// The snapshot is of the LOCAL listing tree this command is about to send — hashes of every file,
// verbatim copies of the text — so what was published is RECORDED rather than reconstructed from git
// history afterwards. Fail-closed for a metadata push (publishGate): no snapshot, no publish. A
// binary-only push ships no listing bytes, so a failed snapshot is recorded and does not block it.
export function preparePush({
  args,
  spec,
  plan,
  command,
  approval = null,
  snapshotFn = captureSnapshot,
  recordFn = recordPublish,
}) {
  const dirs = [...new Set([spec.metadataDir, spec.screenshotsDir].filter(Boolean))];
  // The ledger + snapshots live at the REPO root even when --project names the game dir (I044),
  // under var/release.
  const root = ledgerRootFor(args.project);
  // A notes-only push sends listing bytes (changelogs), so it is fail-closed like --publish-metadata.
  const publishMetadata = !!(args.publishMetadata || args.releaseNotesOnly);
  const snapshot = snapshotFn({
    root,
    metadataRoot: args.metadataRoot,
    dirs,
    store: args.store,
    track: args.track,
    write: !args.dryRun,
  });
  const gate = publishGate({ publishMetadata, snapshot, dryRun: args.dryRun });
  if (!gate.ok) return { ok: false, status: "snapshot_required", reason: gate.reason, snapshot };
  const row = recordFn({
    root,
    store: args.store,
    track: args.track,
    mode: plan.mode,
    flow: args.flow,
    publishMetadata,
    dryRun: args.dryRun,
    artifactPath: plan.opts?.aab ?? plan.opts?.ipa ?? null,
    // The approved file, which is the one that is sent: the file in the project can change meanwhile.
    artifactHash: plan.verify?.record?.artifactHash ?? safeHash(plan.opts?.aab),
    // A promotion names its versionCode; a binary upload's comes off the release-verify record for
    // that exact artifact (we do not re-parse the AAB just to fill a ledger field).
    versionCode: plan.versionCode ?? plan.verify?.record?.versionCode ?? null,
    rollout: args.rollout,
    command,
    snapshot,
    approval,
  });
  return { ok: true, status: null, reason: null, snapshot, row, root };
}

const ownSettings = (args, env) =>
  fastlaneSettings({ cwd: args.toolchainRoot, env, standard: supplyfileContent() });

function cmdUpload(args, env, scrub) {
  if (!args.store) out({ cmd: "upload", status: "store_required" }, 1);
  const refused = flagRefusal(args);
  if (refused) out({ cmd: "upload", store: args.store, ...refused }, 1);
  const spec = loadSpec(args.store);
  const tool = detectTool((c, a) => toolProbe(c, a, { scrub }));
  const gemfileExists = existsSync(path.join(args.toolchainRoot, "Gemfile"));
  const inv = fastlaneInvocation({ bundler: tool.bundler, gemfileExists });
  const ts = uploadToolStatus(tool, inv);
  const credMissing = credentialBlockers(spec, env);

  // Toolchain + credential blockers first (cheap, don't depend on the release-verify gate).
  if (!ts.ok)
    out({ cmd: "upload", store: args.store, status: ts.reason, hint: UPLOAD_HINTS[ts.reason] }, 1);
  if (credMissing.length)
    out(
      {
        cmd: "upload",
        store: args.store,
        status: "credentials_missing",
        credentialsMissing: credMissing,
      },
      1,
    );

  // Fail-closed release-verify + placeholder gates — resolved as late as possible so the exact
  // artifact is re-hashed and its packed digests re-read immediately before we build the fastlane
  // command + spawn. Play: binary upload requires --artifact (sets opts.aab) + a passing record;
  // promotion references a versionCode with no --artifact (the placeholder gate resolves through the
  // recorded artifact). A non-Play call WITH an artifact runs the placeholder gate too; only a
  // metadata-only non-Play call still passes through (nothing shipped).
  const plan = args.releaseNotesOnly
    ? notesOnlyPlan({ ...args, env })
    : resolveUploadPlan({
        store: args.store,
        track: args.track,
        artifact: args.artifact,
        versionCode: args.versionCode,
        fromTrack: args.fromTrack,
        testflight: args.testflight,
        submit: args.submit,
        root: args.project,
        env,
      });

  // The real reason first: the checklist below only knows that the build is not ready.
  if (!plan.ok)
    out(
      {
        cmd: "upload",
        store: args.store,
        status: plan.status ?? "blocked",
        mode: plan.mode,
        reason: plan.reason,
        detail: "release-verify gate blocked this upload (fail-closed)",
      },
      1,
    );

  // Run `validate` internally rather than lean on procedural guidance (D3): the runtime-launch item
  // reflects the same fail-closed verdict, so a blocked checklist (missing listing text/images OR an
  // unverified binary) stops the upload here. Scoped to a binary upload — a promotion ships no listing
  // and references an already-live versionCode, so the record gate (plan.ok) is its check, not the local
  // metadata checklist.
  if (args.store === "play" && plan.mode === "upload") {
    const present = gatherPresent(spec, args.metadataRoot);
    const validation = evaluateChecklist({
      spec,
      flow: args.flow,
      present,
      runtimeLaunch: uploadPlanToRuntimeLaunch(plan),
    });
    if (!validation.summary.ready)
      out(
        {
          cmd: "upload",
          store: args.store,
          status: "validate_blocked",
          blocked: validation.summary.blocked,
          detail: "store-deploy validate is blocked — resolve before upload",
        },
        1,
      );
  }
  // An upload that sends listing text (--publish-metadata, either store) runs the claim gate.
  const claimsBlock = uploadClaimsBlock(args, spec);
  if (claimsBlock) out(claimsBlock, 1);

  const { rollout, submit, dryRun, publishMetadata, releaseNotesOnly } = args;
  const { appVersion, skipScreenshots, overwriteScreenshots } = args;
  const opts = { ...plan.opts, rollout, submit, dryRun, publishMetadata, releaseNotesOnly };
  Object.assign(opts, { appVersion, skipScreenshots, overwriteScreenshots });
  Object.assign(opts, { testflight: args.testflight, buildNumber: args.versionCode });
  // On Windows, fastlane would write to, and delete, the key folder of the home folder.
  const privateHome = process.platform === "win32" && Boolean(opts.ipa);
  // fastlane runs in another folder, so a path from here must be absolute.
  if (opts.serviceAccountJson) opts.serviceAccountJson = path.resolve(opts.serviceAccountJson);
  const gemfile = gemfileExists ? path.join(args.toolchainRoot, "Gemfile") : null;
  let childEnv = fastlaneEnv({ store: args.store, env, gemfile });
  const sendsListing = publishMetadata || releaseNotesOnly;
  const listingPaths = (root) => ({
    metadataPath: path.join(root, spec.metadataDir),
    screenshotsPath: args.store === "apple" ? path.join(root, spec.screenshotsDir) : null,
  });
  if (sendsListing) Object.assign(opts, listingPaths(args.metadataRoot));
  const argsList = uploadArgs(args.store, opts);
  const found = ownSettings(args, env);
  const unused =
    found && `Not used by this command: ${found}. Only the options you give here count`;
  const version = fastlaneVersion(args.toolchainRoot, tool.fastlaneVersion);
  const apple = appleSendNotice({
    ...{ ipa: opts.ipa, env, version, privateHome },
    root: releaseRootFor(args.project),
  });
  const notice = [plan.notice, unused, apple].filter(Boolean).join(". ") || undefined;
  const command = `${inv.mode === "bare" ? "fastlane" : "bundle exec fastlane"} ${argsList.join(" ")}`;

  // The immutable release manifest of exactly this operation (lib/release-manifest.mjs), and the
  // person's typed approval of it (lib/release-gate.mjs). A dry run sends nothing and spends nothing.
  const manifest = uploadManifest({ args, plan, spec, env });
  if (sendsListing && !manifest.fields.bundleSha256) {
    const reason = `no listing files in ${path.join(args.metadataRoot, spec.metadataDir)}`;
    out({ cmd: "upload", store: args.store, status: "snapshot_required", reason }, 1);
  }
  const file = plan.opts.aab ?? plan.opts.ipa;
  if (file && !sameHash(plan.verify?.record?.artifactHash, manifest.fields.binarySha256)) {
    const reason = `${file} changed while it was checked. Nothing was sent; run the command again`;
    out({ cmd: "upload", store: args.store, status: "artifact_changed", reason }, 1);
  }
  const releaseRoot = releaseRootFor(args.project);
  let copy = null;
  let approval = { manifestId: manifest.id };
  let gate = null;
  if (args.dryRun) {
    writeManifest(releaseRoot, manifest);
    gate = releaseGate(releaseRoot, manifest.id, { env });
  } else {
    const { bundleSha256, track } = manifest.fields;
    const listing = sendsListing && {
      ...{ from: args.metadataRoot, dirs: [spec.metadataDir, spec.screenshotsDir] },
      sha256: bundleSha256,
      hash: (metadataRoot) => listingTreeHash({ spec, metadataRoot, store: args.store, track }),
    };
    const auth = authorizeUpload({ releaseRoot, manifest, file, listing, env });
    if (!auth.ok) out({ ...auth.result, notice, store: args.store, mode: plan.mode }, 1);
    approval = auth.approval;
    copy = auth.copy;
    // However this command ends. Ctrl+C reaches fastlane too; the outcome is still written first.
    process.on("exit", () => {
      const left = dropCopy(approval.key, { root: releaseRoot });
      if (left) console.error(left);
    });
    process.on("SIGINT", () => process.exit(130));
  }

  // The snapshot is taken of what is sent.
  const sent = copy?.listingRoot ? { ...args, metadataRoot: copy.listingRoot } : args;
  const prepared = preparePush({ args: sent, spec, plan, command, approval });
  if (!prepared.ok && approval.key)
    reconcile(releaseRoot, manifest.id, "absent", { source: "not-sent:snapshot_required" });
  if (!prepared.ok)
    out(
      {
        cmd: "upload",
        store: args.store,
        status: prepared.status,
        mode: plan.mode,
        reason: prepared.reason,
        detail:
          "a metadata publish is fail-closed on a before-push snapshot of the listing tree — nothing was sent",
      },
      1,
    );
  const { snapshot, row, root } = prepared;

  if (args.dryRun) {
    recordPublishResult({ root, id: row.id, status: "dry_run", exit: 0 });
    out(
      {
        cmd: "upload",
        store: args.store,
        status: "dry_run",
        flow: args.flow,
        mode: plan.mode,
        notice,
        publishMetadata: args.publishMetadata,
        ledgerId: row.id,
        manifestId: manifest.id,
        approval: gate.ok ? "ready" : gate.status,
        ...(gate.ok ? {} : { approvalNext: gate.next }),
        command,
      },
      0,
    );
  }
  if (opts.aab) opts.aab = copy.path;
  if (opts.ipa) opts.ipa = copy.path;
  if (sendsListing) Object.assign(opts, listingPaths(copy.listingRoot));
  if (privateHome) {
    mkdirSync(copy.home); // deleted with the copy
    const where = ["-e", "puts Gem.path.join(File::PATH_SEPARATOR)"];
    childEnv = withPrivateHome(
      childEnv,
      copy.home,
      toolProbe("ruby", where, { env: childEnv, scrub }).out,
    );
  }
  const r = runFastlane({
    ...{ inv, scrub, cwd: copy.cwd, argsList: uploadArgs(args.store, opts) },
    ...{ env: childEnv, keepEnv: [APPLE_KEY] },
  });
  const status = r.status === 0 ? "uploaded" : "fastlane_error";
  recordPublishResult({ root, id: row.id, status, exit: r.status });
  recordOutcome(releaseRoot, approval, r.status);
  out(
    {
      cmd: "upload",
      store: args.store,
      status,
      exit: r.status,
      mode: plan.mode,
      notice,
      publishMetadata: args.publishMetadata,
      ledgerId: row.id,
      manifestId: manifest.id,
      ...(r.status === 0
        ? {}
        : {
            next: `the store outcome is unknown — reconcile before any retry: store-deploy.mjs reconcile --manifest ${manifest.id}`,
          }),
      snapshot: snapshot.ok ? { id: snapshot.id, treeHash: snapshot.treeHash } : null,
      command,
    },
    r.status === 0 ? 0 : 1,
  );
}

// The release approval commands (lib/release-commands.mjs). Roots resolve like an upload's.
function playTrackQuery(args, env, scrub) {
  return ({ track, packageName }) => {
    const tool = detectTool((c, a) => toolProbe(c, a, { scrub }));
    const gemfileExists = existsSync(path.join(args.toolchainRoot, "Gemfile"));
    const inv = fastlaneInvocation({ bundler: tool.bundler, gemfileExists });
    if (!inv.cmd) return null;
    const argsList = ["run", "google_play_track_version_codes", `track:${track}`];
    argsList.push(
      `package_name:${packageName}`,
      `json_key:${env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON}`,
    );
    const r = runFastlane({ inv, argsList, cwd: args.toolchainRoot, scrub, stdio: "pipe" });
    return r.status === 0 ? parseTrackVersionCodes(String(r.stdout ?? "")) : null;
  };
}
const RELEASE_CMDS = {
  reconcile: (args, env, scrub) =>
    reconcileCommand({
      args,
      releaseRoot: releaseRootFor(args.project),
      queryFn: playTrackQuery(args, env, scrub),
    }),
  "lane-approval": (args, env) =>
    laneApproval({
      args: { ...args, versionCode: args.versionCode, appVersion: args.appVersion },
      spec: loadSpec(args.store === "apple" ? "apple" : "play"),
      env,
      releaseRoot: releaseRootFor(args.project),
      hashFn: sha256File,
      planFn: resolveUploadPlan,
      settings: ownSettings(args, env),
      note: appleSendNotice({
        ...{ ipa: args.artifact, env, privateHome: Boolean(args.privateHome) },
        version: args.privateHome ?? fastlaneVersion(args.toolchainRoot),
        root: releaseRootFor(args.project),
      }),
    }),
  "lane-outcome": (args) => laneOutcome({ args, releaseRoot: releaseRootFor(args.project) }),
  // Resolve the build from git + records + ledger and dry-run its checks. Never uploads.
  plan: (args, env) => releasePlanCommand({ args, env, deps: planDeps(args) }),
};

function planDeps(args) {
  const store = args.store ?? "play";
  return {
    readRecords: () => readRecords(args.project),
    readLedger: () => readLedger(ledgerRootFor(args.project)),
    git: () => gitState(args.project),
    hashFn: sha256File,
    verify: ({ artifact, track }) =>
      computeBundleVerification({
        store,
        track,
        artifact,
        project: args.project,
        stage: "validate",
      }),
    checklist: () => {
      const spec = loadSpec(store);
      const present = gatherPresent(spec, args.metadataRoot);
      return evaluateChecklist({
        spec,
        flow: args.flow,
        present,
        extraItems: [listingClaimsItem(args, spec, present), shotItem(args, spec, present)],
      });
    },
  };
}

// HEAD and a dirty flag, or nulls outside a git checkout. Never throws.
function gitState(cwd) {
  const git = (a) =>
    String(spawnSyncCmd("git", a, { cwd, stdio: "pipe", scrub: [] }).stdout ?? "").trim();
  try {
    return {
      head: git(["rev-parse", "HEAD"]) || null,
      dirty: git(["status", "--porcelain"]) !== "",
    };
  } catch {
    return { head: null, dirty: null };
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  withPipelineEvent(
    "store-deploy",
    () => {
      const args = parseArgs(process.argv.slice(2));
      const refused = optionRefusal(args);
      if (refused) out({ cmd: args.cmd, ...refused, detail: refused.reason }, 1);
      // fastlane reads the resolved config from its env; the scrub set goes to every spawn explicitly
      const resolved = applyDeployEnv({ project: args.project });
      if (resolved.error) out(resolved.error, 1);
      const env = process.env;
      // Research-derived (reference-teardown) assets never reach a store: bundle and upload refuse.
      if (args.cmd === "bundle" || args.cmd === "upload") {
        const leak = exportLeakCheck(OWN_PROJ, { release: true });
        if (leak) out({ cmd: args.cmd, status: "teardown_leak", detail: leak.message }, 1);
      }
      try {
        if (args.cmd === "preflight") cmdPreflight(args, env, resolved.scrub);
        else if (args.cmd === "validate") cmdValidate(args);
        else if (args.cmd === "init") cmdInit(args);
        else if (args.cmd === "bundle") cmdBundle(args);
        else if (args.cmd === "upload") cmdUpload(args, env, resolved.scrub);
        else if (args.cmd === "approve")
          return approveCommand({ args, releaseRoot: releaseRootFor(args.project) }).then(
            (r) => out(r.result, r.code),
            (e) => out({ error: "crash", detail: String(e?.message || e) }, 1),
          );
        else if (RELEASE_CMDS[args.cmd]) {
          const r = RELEASE_CMDS[args.cmd](args, env, resolved.scrub);
          out(r.result, r.code);
        } else
          out(
            {
              error: "usage",
              detail:
                "commands: preflight | init | validate | bundle | upload | approve | plan | reconcile | lane-approval | lane-outcome",
              got: args.cmd,
            },
            1,
          );
      } catch (e) {
        out({ error: "crash", detail: String(e?.message || e) }, 1);
      }
    },
    { untilExit: true },
  );
}
