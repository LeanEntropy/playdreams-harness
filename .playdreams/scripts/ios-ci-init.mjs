// Scaffold an iOS workflow into a project's `.github/workflows/`, filled from what the project
// already declares, and print the `gh secret set` commands the OPERATOR runs themselves.
//
//   node ios-ci-init.mjs [--workflow testflight|listing] [--project <dir>] [--force] [--dry-run] [--sdk-floor <n>]
//
// `testflight` (default) is the signed internal build; `listing` is the App Store listing push
// (metadata + screenshots, four modes, the `PUBLISH LISTING` phrase), which builds nothing.
//
// SCAFFOLD-AND-OWN, deliberately. The emitted workflow is the project's file from the moment it is
// written: the harness updater does not manage it and will never overwrite it. Pinned Godot versions,
// Xcode runner-image drift and Apple's own tooling all move underneath a template the harness cannot
// test end to end, so pretending to keep it in sync would be a promise nothing can keep. `--force` is
// the explicit "re-scaffold, I accept losing my edits" switch.
//
// NEVER A SECOND PIPELINE. A project that already ships an iOS release workflow gets a REFUSAL plus a
// capability gap report (ios-ci-detect.mjs), not another file. Detection is by what a workflow DOES,
// so a pipeline named `release-ios.yml` is found just as surely as one on this script's own path —
// the old `existsSync(WORKFLOW_REL)` guard was a filename check and silently missed every other name.
// The report exists because a bare refusal is the wrong outcome here: the pipeline that already
// exists is usually the one worth keeping (it carries project-specific steps this template has never
// heard of), while the parts it is MISSING are release gates whose absence is invisible in a green
// run. So the operator is told what to port, and decides.
//
// CREDENTIALS: this script prints secret NAMES and the command shape for setting them. It never reads,
// writes, requests, stores, or echoes a secret VALUE — there is no flag that would let it.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { productNameFor, resolveIosPreset, sectionKeys } from "./export-ios.mjs";
import { gameDirRel, readConfig, resolveGameRoot } from "./game-dir.mjs";
import { findIosWorkflows, findListingWorkflows, gapReport } from "./ios-ci-detect.mjs";
import { LISTING_SECRETS, SECRETS, secretCommands } from "./ios-ci-secrets.mjs";
import { activeEngineVersion } from "./lib/engine-version.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";

// The secrets tables live in ios-ci-secrets.mjs; re-exported so existing importers keep one site.
export { SECRETS, secretCommands };

export const TEMPLATE_REL = ".playdreams/engines/godot/ci/ios-testflight.yml.tmpl";
export const WORKFLOW_REL = ".github/workflows/ios-testflight.yml";
export const LISTING_TEMPLATE_REL = ".playdreams/engines/godot/ci/ios-listing.yml.tmpl";
export const LISTING_WORKFLOW_REL = ".github/workflows/ios-listing.yml";
export const WORKFLOWS = ["testflight", "listing"];

// The default build-SDK floor. Apple has required the iOS 26 SDK since 2026-04-28; a project on an
// older toolchain overrides it rather than silently building something the store will reject.
export const DEFAULT_SDK_FLOOR = 26;

export function parseArgs(argv) {
  const a = {
    project: null,
    force: false,
    dryRun: false,
    sdkFloor: DEFAULT_SDK_FLOOR,
    godotVersion: null,
    preset: null,
    workflow: "testflight",
  };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === "--project") a.project = path.resolve(argv[++i]);
    else if (v === "--workflow") a.workflow = argv[++i];
    else if (v === "--force") a.force = true;
    else if (v === "--dry-run") a.dryRun = true;
    else if (v === "--sdk-floor") a.sdkFloor = Number(argv[++i]);
    else if (v === "--godot-version") a.godotVersion = argv[++i];
    else if (v === "--preset") a.preset = argv[++i];
    else throw new Error(`ios-ci-init: unknown argument "${v}"`);
  }
  if (!Number.isInteger(a.sdkFloor) || a.sdkFloor < 1)
    throw new Error("ios-ci-init: --sdk-floor must be a positive integer");
  if (!WORKFLOWS.includes(a.workflow))
    throw new Error(`ios-ci-init: --workflow must be ${WORKFLOWS.join(" or ")}`);
  return a;
}

// The engine version the workflow pins, in the `<major>.<minor>.<patch>` + release shape the Godot
// download URLs use. Godot's `config/features` and the harness config both carry only major.minor, and
// the PATCH IS NEVER GUESSED: the download URL and the export-template directory name are both exact,
// so an assumed `.0` produces a run that downloads a real engine and exports against templates the
// project does not match — a silent wrong build rather than an error. When the patch is unknown this
// returns a refusal naming `--godot-version`, which is a question the operator can answer in a second.
export function godotVersionFrom(projectGodotText, configEngineVersion = null, override = null) {
  const pick = (raw, source) => {
    const m = /^(\d+\.\d+\.\d+)(?:-([A-Za-z0-9.]+))?$/.exec(String(raw ?? "").trim());
    return m ? { ok: true, version: m[1], release: m[2] ?? "stable", source } : null;
  };
  const fromOverride = pick(override, "--godot-version");
  if (fromOverride) return fromOverride;
  if (override)
    return {
      ok: false,
      reason: `--godot-version "${override}" is not <major>.<minor>.<patch>[-release]`,
    };
  const fromConfig = pick(configEngineVersion, "config.json engineVersion");
  if (fromConfig) return fromConfig;
  const feat = /config\/features=PackedStringArray\("(\d+)\.(\d+)(?:\.(\d+))?"/.exec(
    projectGodotText ?? "",
  );
  if (feat?.[3])
    return {
      ok: true,
      version: `${feat[1]}.${feat[2]}.${feat[3]}`,
      release: "stable",
      source: "project.godot",
    };
  const partial = feat ? `${feat[1]}.${feat[2]}` : null;
  return {
    ok: false,
    reason: partial
      ? `the project declares Godot ${partial} with no patch version, and the workflow pins an exact build — pass --godot-version ${partial}.x (e.g. ${partial}.1, or ${partial}.0-rc1)`
      : "could not determine the Godot version — project.godot declares no config/features version; pass --godot-version <x.y.z>",
  };
}

// Pure: fill the template. Placeholders are `@@NAME@@` rather than `{{NAME}}` so nothing can be
// confused with a GitHub Actions `${{ }}` expression — including by a careless later edit.
export function fillTemplate(template, values) {
  const missing = [...String(template).matchAll(/@@([A-Z0-9_]+)@@/g)]
    .map((m) => m[1])
    .filter((k) => values[k] == null);
  if (missing.length)
    throw new Error(
      `ios-ci-init: template placeholder(s) with no value: ${[...new Set(missing)].join(", ")}`,
    );
  return String(template).replace(/@@([A-Z0-9_]+)@@/g, (_, k) => String(values[k]));
}

// Resolve everything the template needs from committed project source. Returns {ok:false, reason} so
// the CLI can refuse with one clear line rather than emitting a workflow that cannot possibly run.
export function resolveValues({
  presetsText,
  projectGodotText,
  gameDir,
  configEngineVersion = null,
  sdkFloor = DEFAULT_SDK_FLOOR,
  presetName = null,
  godotVersion = null,
  listing = false, // the listing workflow pins no engine, so it never asks for a Godot patch
}) {
  const r = resolveIosPreset(presetsText ?? "", presetName);
  if (!r.ok) return { ok: false, reason: r.reason };
  const options = sectionKeys(presetsText, r.preset.options ?? r.preset.section);
  const bundle = String(options["application/bundle_identifier"] ?? "").trim();
  if (!bundle)
    return {
      ok: false,
      reason:
        "the iOS preset declares no application/bundle_identifier — set it in the committed preset first",
    };
  if (listing) return { ok: true, bundle, values: { APPLE_APP_BUNDLE_ID: bundle } };
  const godot = godotVersionFrom(projectGodotText, configEngineVersion, godotVersion);
  if (!godot.ok) return { ok: false, reason: godot.reason };
  return {
    ok: true,
    bundle,
    product: productNameFor({ options, projectGodotText, presetName: r.preset.name }),
    godot,
    values: {
      GODOT_VERSION: godot.version,
      GODOT_RELEASE: godot.release,
      // gameDir is resolved, never hardcoded: the harness supports a non-default layout and a
      // workflow with a literal `Game/` in it breaks the moment a project uses one.
      GAME_DIR: gameDir || ".",
      APPLE_APP_BUNDLE_ID: bundle,
      IOS_PRESET: r.preset.name,
      XCODE_SDK_FLOOR: String(sdkFloor),
    },
  };
}

// The committed project source both workflows are filled from, or a one-line refusal.
function readProjectSource(projectRoot, fail) {
  const cfg = readConfig(projectRoot);
  const gameRoot = resolveGameRoot(projectRoot);
  const presetsPath = path.join(gameRoot, "export_presets.cfg");
  if (!existsSync(presetsPath))
    fail(
      `no export_presets.cfg at ${presetsPath} — add an iOS export preset in the Godot editor and commit it`,
    );
  const projectGodotPath = path.join(gameRoot, "project.godot");
  return {
    cfg,
    presetsText: readFileSync(presetsPath, "utf8"),
    projectGodotText: existsSync(projectGodotPath) ? readFileSync(projectGodotPath, "utf8") : "",
  };
}

// The listing workflow. ONE listing pipeline per repo, detected by what a workflow RUNS (a listing
// lane), not by its filename: two of them would push one app-level page from two places.
function scaffoldListing({ args, projectRoot, harnessRoot, fail }) {
  const out = path.join(projectRoot, LISTING_WORKFLOW_REL);
  const existing = findListingWorkflows(projectRoot).map((w) => w.rel);
  if ((existing.length || existsSync(out)) && !args.force && !args.dryRun)
    fail(
      `this project ALREADY has a listing workflow: ${existing.join(", ") || LISTING_WORKFLOW_REL}. NOTHING WAS WRITTEN — keep that one, or pass --force to write ${LISTING_WORKFLOW_REL} anyway (it replaces a file at that path; any other stays, and the repo then has two).`,
    );
  const src = readProjectSource(projectRoot, fail);
  const resolved = resolveValues({ ...src, presetName: args.preset, listing: true });
  if (!resolved.ok) fail(resolved.reason);
  const content = fillTemplate(
    readFileSync(path.join(harnessRoot, LISTING_TEMPLATE_REL), "utf8"),
    resolved.values,
  );
  if (args.dryRun) console.log(`${content}\n[ios-ci-init] --dry-run: nothing written (${out})`);
  else {
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, content);
    console.log(`[ios-ci-init] [V] wrote ${LISTING_WORKFLOW_REL}`);
  }
  console.log(`\n  bundle id    ${resolved.bundle}   (committed project source — not a secret)`);
  console.log(
    "\nSet these THREE secrets yourself, in your own shell. This tool never sees a value:\n",
  );
  for (const line of secretCommands(LISTING_SECRETS)) console.log(`  ${line}`);
  console.log(
    "\n  Needs Gemfile + fastlane/ from `store-deploy.mjs init --store apple`, and the GitHub\n" +
      "  Environment `store-release` with Required reviewers (Settings > Environments): the reviewer's\n" +
      "  click is the release approval; without it a publish/repair refuses (ci_unprotected). Then:\n" +
      "  Actions > iOS store listing > Run workflow, mode=verify first. publish/repair need confirm=PUBLISH LISTING.",
  );
  process.exit(0);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(String(e?.message ?? e));
    process.exit(1);
  }
  const harnessRoot = repoRootFrom(import.meta.url);
  const projectRoot = args.project ?? harnessRoot;
  const fail = (m) => {
    console.error(`[ios-ci-init] BLOCKED: ${m}`);
    process.exit(1);
  };
  if (args.workflow === "listing") scaffoldListing({ args, projectRoot, harnessRoot, fail });

  // BEFORE anything else, including the preset checks: an operator who already has a pipeline needs
  // the gap report even when their export presets are laid out in a way this scaffolder would reject.
  const existing = findIosWorkflows(projectRoot);
  if (existing.length) {
    const where = existing.map((w) => w.rel).join(", ");
    console.log(`[ios-ci-init] this project ALREADY has an iOS release pipeline: ${where}\n`);
    console.log("How it compares to the workflow this would have scaffolded:\n");
    for (const line of gapReport(existing)) console.log(line);
    console.log(
      "\n  [X] = the scaffold gates this and yours does not   [?] = not decidable from the YAML" +
        "\n  [V] = yours already covers it\n",
    );
    // --dry-run is exempt from the refusal because it writes nothing and printing the template is
    // exactly what an operator with an existing pipeline needs: the [X] items above are only
    // actionable if the steps that implement them can be read.
    if (!args.force && !args.dryRun) {
      console.log(
        "NOTHING WAS WRITTEN. Two iOS pipelines in one repo is the worst outcome available here:\n" +
          "both appear in the Actions list, and the one an operator picks decides which gates ran.\n" +
          "\nPort the [X] items into the pipeline you already have — that keeps your project-specific\n" +
          "steps, which this template does not know about. To read the steps to copy:\n" +
          `  node .playdreams/scripts/ios-ci-init.mjs --project <dir> --dry-run   # prints the template\n` +
          `\nOr pass --force to write ${WORKFLOW_REL} anyway. Understand what that means first:` +
          (existing.some((w) => w.rel === WORKFLOW_REL)
            ? `\n  it REPLACES your ${WORKFLOW_REL} and your edits to it are gone.`
            : `\n  your ${where} is left in place, so the repo ends up with TWO iOS pipelines.`),
      );
      process.exit(1);
    }
    if (args.force)
      console.log(
        existing.some((w) => w.rel === WORKFLOW_REL)
          ? `--force: replacing ${WORKFLOW_REL}. Your edits to it are lost.`
          : `--force: writing ${WORKFLOW_REL} while ${where} REMAINS. This repo will have two iOS\n` +
              "pipelines. Delete or disable one before anyone runs a release.",
      );
    else console.log("--dry-run: nothing will be written. The template follows.\n");
  }

  const { cfg, presetsText, projectGodotText } = readProjectSource(projectRoot, fail);
  const resolved = resolveValues({
    presetsText,
    projectGodotText,
    gameDir: gameDirRel(cfg),
    configEngineVersion: cfg ? activeEngineVersion(cfg) : null,
    sdkFloor: args.sdkFloor,
    presetName: args.preset,
    godotVersion: args.godotVersion,
  });
  if (!resolved.ok) fail(resolved.reason);

  const templatePath = path.join(harnessRoot, TEMPLATE_REL);
  if (!existsSync(templatePath)) fail(`workflow template missing at ${templatePath}`);
  const out = path.join(projectRoot, WORKFLOW_REL);
  // The path-level guard behind the pipeline-level one above: it still catches a file at this exact
  // name that does NOT read as an iOS pipeline (a stub, a disabled placeholder). --dry-run is exempt
  // for the same reason as above — it writes nothing, so refusing to print is pure obstruction.
  if (existsSync(out) && !args.force && !args.dryRun)
    fail(
      `${WORKFLOW_REL} already exists. It is YOURS — the harness never overwrites it. Pass --force to replace it and lose local edits.`,
    );

  const content = fillTemplate(readFileSync(templatePath, "utf8"), resolved.values);
  if (args.dryRun) {
    console.log(content);
    console.log(`\n[ios-ci-init] --dry-run: nothing written. Target would be ${out}`);
  } else {
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, content);
    console.log(`[ios-ci-init] [V] wrote ${WORKFLOW_REL}`);
  }

  console.log(
    `\n  Godot        ${resolved.godot.version}-${resolved.godot.release}  (from ${resolved.godot.source})`,
  );
  console.log(`  game dir     ${resolved.values.GAME_DIR}`);
  console.log(
    `  preset       ${resolved.values.IOS_PRESET}   product/scheme "${resolved.product}"`,
  );
  console.log(`  bundle id    ${resolved.bundle}   (committed project source — not a secret)`);
  console.log(`  SDK floor    iphoneos ${resolved.values.XCODE_SDK_FLOOR}`);
  console.log(
    "\nSet these SEVEN secrets yourself, in your own shell. This tool never sees a value:\n",
  );
  for (const line of secretCommands()) console.log(`  ${line}`);
  console.log(
    "  ORG secrets are set once per GitHub organization and shared by every game repo you select; REPO secrets are per game. The workflow still accepts the old ASC_* names, with a warning.",
  );
  console.log(
    "\n  Scope: APPLE_ASC_* are FULL-ACCOUNT credentials (they can ship builds, edit listings and manage",
  );
  console.log(
    "  users for every app under the issuer). IOS_PROFILE_BASE64 is per bundle id and is not",
  );
  console.log(
    "  reusable. None of these belongs in the repository — the installed .gitignore already",
  );
  console.log(
    "  refuses .p8/.p12/.cer/.mobileprovision, and that ignore rule is this workflow's prerequisite.",
  );
  console.log(
    "\n  Then: Actions > iOS TestFlight > Run workflow. Read _ios-export.md first — in particular",
  );
  console.log("  what Tier 0 (iOS) does and does not prove, and why there is no iOS Tier 1.");
  process.exit(0);
}
