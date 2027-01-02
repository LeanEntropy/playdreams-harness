// Send a build to TestFlight through the generated Fastfile's `beta` lane — internal by default,
// external only for a project that opted in — and record that a person installed a build.
//
//   node .playdreams/scripts/store-testflight.mjs --ipa <path> [--changelog <text>] [--dry-run] [--project <dir>]
//   node .playdreams/scripts/store-testflight.mjs --external --build-number <n> --short-version <x.y.z>
//        --groups "<A,B>" --confirm "<phrase>" [--changelog <text>] [--dry-run] [--project <dir>]
//   node .playdreams/scripts/store-testflight.mjs --attest-install --short-version <x.y.z> --build-number <n>
//        --device <text> --witness <person> --i-saw-it [--project <dir>]
//
// EXTERNAL IS OFF BY DEFAULT. It needs `"release": { "ios": { "testflightExternal": true } }` in
// .playdreams/config.json, the exact phrase `SEND TO EXTERNAL TESTERS`, at least one group, an install
// record for THIS bundle id + version + build (a person installed it from TestFlight and looked), and
// preflight-ios --distribution external ready (the ATT gate). Every refusal happens BEFORE anything is
// spawned; the phrase reaches the Fastlane child only for an allowed external send, and the lane
// re-checks all of it. An external send distributes an already-uploaded build — it never uploads one.
// App Store submission is not automated here.
//
// Exit: 0 ran or dry-run · 1 refused by policy / verify-ipa blocked / fastlane failed · 2 bad arguments.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { NON_PERSON_WITNESSES } from "./att-attest.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import { spawnSyncCmd } from "./lib/env-child.mjs";
import { iosPreset } from "./lib/preflight-ios-core.mjs";
import { appleSendNotice, fastlaneVersion } from "./lib/release-apple-tool.mjs";
import { readReleaseConfig } from "./lib/release-config.mjs";
import {
  EXTERNAL_CONFIRM_PHRASE,
  externalTestflightDecision,
  INSTALL_RECORD,
  installEvidenceFor,
} from "./lib/testflight-policy.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { collect } from "./preflight-ios.mjs";
import {
  detectTool,
  fastlaneInvocation,
  fastlaneSpawnOptions,
  resolveDeployEnv,
  toolProbe,
} from "./store-deploy.mjs";

const TAG = "[store-testflight]";
const VALUE_FLAGS = {
  "--ipa": "ipa",
  "--build-number": "buildNumber",
  "--short-version": "shortVersion",
  "--groups": "groups",
  "--confirm": "confirm",
  "--changelog": "changelog",
  "--project": "project",
  "--device": "device",
  "--witness": "witness",
};

export function parseArgs(argv) {
  const a = { external: false, attestInstall: false, dryRun: false, sawIt: false };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === "--external") a.external = true;
    else if (f === "--attest-install") a.attestInstall = true;
    else if (f === "--dry-run") a.dryRun = true;
    else if (f === "--i-saw-it") a.sawIt = true;
    else if (VALUE_FLAGS[f]) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${f} needs a value`);
      a[VALUE_FLAGS[f]] = v;
    } else throw new Error(`unknown argument: ${f}`);
  }
  const modes = [a.attestInstall, a.external, a.ipa !== undefined].filter(Boolean).length;
  if (modes !== 1)
    throw new Error("give exactly one of --ipa <path>, --external … or --attest-install …");
  if (a.external || a.attestInstall)
    for (const k of ["buildNumber", "shortVersion"])
      if (!String(a[k] ?? "").trim())
        throw new Error(`--${k === "buildNumber" ? "build-number" : "short-version"} is required`);
  a.groups = String(a.groups ?? "")
    .split(",")
    .map((g) => g.trim())
    .filter(Boolean);
  if (a.project) a.project = path.resolve(a.project);
  return a;
}

// The `fastlane ios beta …` argv (after the fastlane invocation itself). No shell: one element each.
export function betaLaneArgs({ ipa, external, buildNumber, shortVersion, groups, changelog }) {
  const out = ["ios", "beta"];
  if (external)
    out.push(
      "external:true",
      `build_number:${buildNumber}`,
      `app_version:${shortVersion}`,
      `groups:${(groups ?? []).join(",")}`,
    );
  else out.push(`ipa:${ipa}`, "external:false");
  if (changelog) out.push(`changelog:${changelog}`);
  return out;
}

function presetBundleId(root) {
  try {
    const text = readFileSync(path.join(resolveGameRoot(root), "export_presets.cfg"), "utf8");
    const p = iosPreset(text);
    return p.ok ? String(p.options["application/bundle_identifier"] ?? "").trim() : "";
  } catch {
    return "";
  }
}

export function readInstalls(root) {
  try {
    const v = JSON.parse(readFileSync(path.join(root, INSTALL_RECORD), "utf8"));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// Append one install sighting. The witness rules are att-attest's: a PERSON, never automation.
export function attestInstall({ root, args, now = () => new Date().toISOString() }) {
  const no = (reason) => ({ ok: false, reason });
  for (const k of ["device", "witness"])
    if (!String(args[k] ?? "").trim()) return no(`--${k} is required`);
  if (!args.sawIt)
    return no(
      "--i-saw-it is required: a person installed this build from TestFlight on a real device and ran it",
    );
  const norm = String(args.witness)
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  if (norm.length < 2 || NON_PERSON_WITNESSES.has(norm))
    return no(
      `the witness must be a PERSON who installed the build — "${args.witness}" is not one`,
    );
  const bundleId = presetBundleId(root);
  if (!bundleId)
    return no("no application/bundle_identifier in the iOS preset — cannot key the record");
  const entry = {
    bundleId,
    shortVersion: String(args.shortVersion).trim(),
    buildNumber: String(args.buildNumber).trim(),
    device: args.device,
    witness: args.witness,
    recordedAt: now(),
  };
  const file = path.join(root, INSTALL_RECORD);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify([...readInstalls(root), entry], null, 2)}\n`);
  return { ok: true, reason: "", entry, file };
}

// The whole CLI as a function. Returns the exit code; `spawnFn`/`detectFn` are injectable so tests
// prove nothing is spawned on a refusal.
export async function run(argv, opts = {}) {
  const {
    env = process.env,
    scrub,
    log = console.log,
    error = console.error,
    spawnFn = spawnSyncCmd,
    detectFn = () => detectTool((c, a) => toolProbe(c, a, { scrub })),
    root: rootOverride,
    platform = process.platform,
  } = opts;
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    error(`${TAG} ${e.message}`);
    return 2;
  }
  const root = args.project ?? rootOverride ?? repoRootFrom(import.meta.url);

  if (args.attestInstall) {
    const r = attestInstall({ root, args });
    if (!r.ok) {
      error(`${TAG} REFUSED: ${r.reason}`);
      return 1;
    }
    log(
      `${TAG} recorded install of ${r.entry.bundleId} ${r.entry.shortVersion} (${r.entry.buildNumber}) in ${INSTALL_RECORD}`,
    );
    return 0;
  }

  let decision = externalTestflightDecision({ external: false });
  if (args.external) {
    const config = readReleaseConfig(root);
    const installEvidence = installEvidenceFor(readInstalls(root), {
      bundleId: presetBundleId(root),
      shortVersion: args.shortVersion,
      buildNumber: args.buildNumber,
    });
    const pf = await collect({
      root,
      distribution: "external",
      shortVersion: args.shortVersion,
      env,
    });
    decision = externalTestflightDecision({
      optedIn: config.ios.testflightExternal === true && config.errors.length === 0,
      external: true,
      confirm: args.confirm,
      groups: args.groups,
      installEvidence,
      preflight: pf,
    });
    if (!decision.allowed) {
      error(`${TAG} REFUSED: ${decision.reason}`);
      for (const c of pf.checks.filter((x) => x.severity === "blocker"))
        error(`${TAG}   preflight blocker ${c.id}: ${c.message}`);
      return 1;
    }
  }

  const laneArgs = betaLaneArgs({ ...args, external: decision.mode === "external" });
  if (args.dryRun) {
    log(`${TAG} dry run (${decision.mode}) — would run: fastlane ${laneArgs.join(" ")}`);
    return 0;
  }
  const tool = detectFn();
  const inv = fastlaneInvocation({
    bundler: tool.bundler,
    gemfileExists: existsSync(path.join(root, "Gemfile")),
  });
  if (!inv.cmd) {
    error(`${TAG} the project pins a Gemfile but Bundler is not installed (gem install bundler)`);
    return 1;
  }
  // The generated Fastfile says this itself, before the approval; an edited one may not.
  const fastfile = path.join(root, "fastlane", "Fastfile");
  if (existsSync(fastfile) && !readFileSync(fastfile, "utf8").includes("pd_private_home(file)")) {
    const version = fastlaneVersion(root, tool.fastlaneVersion);
    const notice = appleSendNotice({ ipa: args.ipa, env, version, platform });
    if (notice) error(`${TAG} ${notice}`);
  }
  const childEnvBase = { ...env };
  delete childEnvBase.PLAYDREAMS_TESTFLIGHT_CONFIRM;
  if (decision.mode === "external")
    childEnvBase.PLAYDREAMS_TESTFLIGHT_CONFIRM = EXTERNAL_CONFIRM_PHRASE;
  const r = spawnFn(inv.cmd, [...inv.args, ...laneArgs], {
    ...fastlaneSpawnOptions({ cwd: root, scrub }),
    env: childEnvBase,
  });
  if (r.status !== 0) {
    error(`${TAG} fastlane exited ${r.status ?? r.error?.message}`);
    return 1;
  }
  log(`${TAG} ${decision.mode} TestFlight lane finished`);
  return 0;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  let project = null;
  const i = argv.indexOf("--project");
  if (i >= 0 && argv[i + 1]) project = path.resolve(argv[i + 1]);
  const root = project ?? repoRootFrom(import.meta.url);
  const resolved = resolveDeployEnv({ project: root });
  if (resolved.error) {
    console.error(`${TAG} ${resolved.error.detail}`);
    process.exit(1);
  }
  const env = { ...process.env, ...resolved.env };
  process.exit(await run(argv, { env, scrub: resolved.scrub, root }));
}
