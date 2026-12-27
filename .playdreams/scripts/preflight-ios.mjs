// iOS SOURCE preflight: everything an iOS release needs that is decidable from committed project
// source, on any OS, before a macOS runner spends its time — preset, icons, privacy/ATT declarations
// and the ATT eyewitness record, AdMob ids, CI secret NAMES, the project's `release.ios` declaration,
// and the optional stacks it declares (firebase, gameanalytics, native-plugins).
//
//   node .playdreams/scripts/preflight-ios.mjs [--project <dir>] [--preset <name>]
//        [--short-version <x.y.z>] [--distribution internal|external] [--before-build] [--json]
//
// Exit 1 on any blocker, 0 when ready, 2 on bad arguments. With `--before-build` (the CI build) a blocker
// is a warning, the exit code is 0 and the build goes on: the blockers are written down, and
// verify-ipa.mjs refuses the finished .ipa because of them, before the upload. `--distribution internal` (internal TestFlight)
// downgrades only the missing ATT eyewitness record to a warning — that build is the device the
// sighting is taken on; external TestFlight and App Store submission keep it a blocker (the default).
// `--project` is the project ROOT (where .playdreams/ lives); the game dir is resolved from its config.
// Secret values are never read into output: the env is loaded only to report which names are set.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGameRoot } from "./game-dir.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { saveIosFindings } from "./lib/ios-upload-findings.mjs";
import { coreChecks, iosPreset, stackChecks } from "./lib/preflight-ios-core.mjs";
import { readReleaseConfig } from "./lib/release-config.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { EXIT, report, verdict } from "./verdict.mjs";

export const DISTRIBUTIONS = ["internal", "external"];

const readOr = (fsLike, file) => {
  try {
    return fsLike.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

export async function collect({
  root,
  distribution = "external",
  shortVersion,
  env = process.env,
  fsLike = nodeFs,
  preset = null,
  isTracked,
}) {
  const readFileFn = fsLike.readFileSync;
  const config = readReleaseConfig(root, { readFileFn });
  const gameDir = resolveGameRoot(root, readFileFn);
  const presetText = readOr(fsLike, path.join(gameDir, "export_presets.cfg"));
  const projectGodotText = readOr(fsLike, path.join(gameDir, "project.godot"));
  const p = iosPreset(presetText, preset);
  const version =
    String(shortVersion ?? "").trim() ||
    String((p.ok && p.options["application/short_version"]) || "").trim();
  const checks = [
    ...coreChecks({
      root,
      gameDir,
      presetText,
      projectGodotText,
      config,
      env,
      version,
      distribution,
      fsLike,
      presetName: preset,
    }),
    ...(await stackChecks({
      root,
      gameDir,
      presetText,
      config,
      fsLike,
      presetName: preset,
      isTracked,
    })),
  ];
  const blockers = checks.filter((c) => c.severity === "blocker").length;
  const warnings = checks.filter((c) => c.severity === "warning").length;
  return { ready: blockers === 0, blockers, warnings, checks };
}

export function parseArgs(argv) {
  const a = {
    project: null,
    preset: null,
    shortVersion: null,
    distribution: "external",
    json: false,
  };
  const value = (i, flag) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === "--json") a.json = true;
    else if (f === "--before-build") a.beforeBuild = true;
    else if (f === "--project") a.project = path.resolve(value(i++, f));
    else if (f === "--preset") a.preset = value(i++, f);
    else if (f === "--short-version") a.shortVersion = value(i++, f);
    else if (f === "--distribution") a.distribution = value(i++, f);
    else throw new Error(`unknown argument: ${f}`);
  }
  if (!DISTRIBUTIONS.includes(a.distribution))
    throw new Error(
      `--distribution must be one of ${DISTRIBUTIONS.join(", ")}, got ${a.distribution}`,
    );
  return a;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[ios-preflight] ${e.message}`);
    process.exit(EXIT.unverifiable);
  }
  const root = args.project ?? repoRootFrom(import.meta.url);
  // A COPY: the env is read for which secret NAMES are present; nothing here exports or prints it.
  const env = loadEnvOrExit(root, { ...process.env });
  const r = await collect({
    root,
    distribution: args.distribution,
    shortVersion: args.shortVersion,
    env,
    preset: args.preset,
  });
  if (args.json) console.log(JSON.stringify(r, null, 2));
  else
    for (const c of r.checks) {
      const tag = { blocker: "BLOCK", warning: "warn", ok: "ok" }[c.severity];
      console.log(`[ios-preflight] ${tag}  ${c.message}`);
      if (c.fix && c.severity !== "ok") console.log(`[ios-preflight]   fix: ${c.fix}`);
    }
  if (args.beforeBuild) {
    const blockers = r.checks.filter((c) => c.severity === "blocker").map((c) => c.message);
    saveIosFindings(root, "preflight", blockers);
    for (const text of blockers) console.error(`[ios-preflight] WARNING: ${text}`);
    if (blockers.length)
      console.error(
        "[ios-preflight] the build goes on; the upload is refused until these are fixed",
      );
    process.exit(0);
  }
  const v = verdict({
    status: r.ready ? "pass" : "fail",
    checked: r.checks.length,
    of: r.checks.length,
    unit: "check(s)",
    subject: args.distribution,
    detail: r.ready
      ? `${r.warnings} warning(s); the .ipa still needs a macOS runner`
      : `${r.blockers} blocker(s): ${[...new Set(r.checks.filter((c) => c.severity === "blocker").map((c) => c.id))].join(", ")}`,
  });
  // --json keeps stdout pure JSON: the verdict line goes to stderr either way.
  process.exit(
    report("ios-preflight", v, args.json ? { log: console.error, error: console.error } : console),
  );
}
