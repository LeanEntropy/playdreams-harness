// Record — or list — the EYEWITNESS evidence that the iOS App Tracking Transparency prompt appears.
//
//   node .playdreams/scripts/att-attest.mjs --version <x.y.z> --device <text> --locale <ll-RR>
//        --observed prompt-shown|prompt-absent --witness <person> --i-saw-it
//        [--notes <text>] [--supersede] [--project <dir>]
//   node .playdreams/scripts/att-attest.mjs --list [--project <dir>]
//
// A game that declares tracking is checked by App Review for an ATT prompt and rejected when none
// appears. The prompt is an OS dialog, once per install, on a device: no repository read can see it.
// preflight-ios.mjs therefore blocks external TestFlight and App Store paths until a PERSON has
// watched it and recorded it here, in `.playdreams/var/release/att-prompt.json` (committed,
// append-only). This tool refuses inference:
//   * every field is required; `--i-saw-it` is the assertion itself, never a default;
//   * the witness is a person — CI, automation, agent, claude, bot and friends are refused;
//   * `prompt-shown` needs a non-EEA region (inside the EEA a GDPR consent form shows in the same
//     launch flow, so the witness cannot say which dialog they saw);
//   * one live entry per version — a new sighting needs `--supersede`, and the old one is KEPT,
//     marked superseded; `prompt-absent` is recorded as easily as a pass and never satisfies the gate;
//   * the AdMob iOS app id in force is stamped in — repointing the ads config expires the record;
//   * a game that does not declare tracking owes no prompt and gets no record.
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGameRoot } from "./game-dir.mjs";
import { ATT_RECORD, EEA_REGIONS, readAttRecords, regionOf } from "./lib/att-evidence.mjs";
import { godotSetting, iosPreset, tracksUsers } from "./lib/preflight-ios-core.mjs";
import { DEFAULT_ADMOB_APP_ID_KEY, readReleaseConfig } from "./lib/release-config.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { EXIT, report, verdict } from "./verdict.mjs";

export const OBSERVED = ["prompt-shown", "prompt-absent"];
export const NON_PERSON_WITNESSES = new Set(
  "ci automation automated agent claude bot script na none unknown tbd inferred assumed".split(" "),
);
const REQUIRED = ["version", "device", "locale", "observed", "witness"];

export function validateAttestation(args, { trackingDeclared, existing = [] }) {
  const no = (reason) => ({ ok: false, reason });
  if (!trackingDeclared)
    return no(
      "att-attest only records games that declare tracking (privacy/tracking_enabled=true in the iOS preset) — no ATT prompt is owed",
    );
  for (const k of REQUIRED)
    if (!String(args[k] ?? "").trim())
      return no(
        `--${k} is required — every field is a fact somebody observed; none may be guessed`,
      );
  if (!OBSERVED.includes(args.observed))
    return no(`--observed must be one of: ${OBSERVED.join(", ")}`);
  if (!args.sawIt)
    return no(
      "--i-saw-it is required: a person launched a FRESH install on a real device and watched the ATT dialog appear (or not). Reading code or a console does not satisfy it",
    );
  const norm = String(args.witness)
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  if (norm.length < 2 || NON_PERSON_WITNESSES.has(norm))
    return no(`the witness must be a PERSON who watched the screen — "${args.witness}" is not one`);
  if (args.observed === "prompt-shown") {
    const region = regionOf(args.locale);
    if (!region)
      return no(
        `--locale ${args.locale} names no region — use a full ll-RR locale outside the EEA, such as en-US`,
      );
    if (EEA_REGIONS.has(region))
      return no(
        `a prompt-shown sighting must come from a non-EEA locale (got ${args.locale}): inside the EEA a GDPR consent form shows in the same launch flow, so the witness cannot say which dialog they saw. Use e.g. en-US`,
      );
  }
  const live = existing.find((e) => e.version === args.version && !e.superseded);
  if (live && !args.supersede)
    return no(
      `version ${args.version} already has a live entry (${live.observed}, ${live.witness}, ${live.recordedAt}) — pass --supersede; the old entry is kept and marked superseded`,
    );
  return { ok: true, reason: "" };
}

// The whole write, as a function: read the preset + project.godot, validate, append, save.
export function recordAttestation({ root, args, now = () => new Date().toISOString() }) {
  const gameDir = resolveGameRoot(root);
  let presetText = "";
  let projectGodot = "";
  try {
    presetText = readFileSync(path.join(gameDir, "export_presets.cfg"), "utf8");
  } catch {
    /* no presets: tracking is not declared */
  }
  try {
    projectGodot = readFileSync(path.join(gameDir, "project.godot"), "utf8");
  } catch {
    /* no project.godot: no AdMob app id to stamp */
  }
  const p = iosPreset(presetText);
  const existing = readAttRecords(root);
  const v = validateAttestation(args, {
    trackingDeclared: p.ok && tracksUsers(p.options),
    existing,
  });
  if (!v.ok) return v;
  if (args.supersede)
    for (const e of existing) if (e.version === args.version && !e.superseded) e.superseded = true;
  const key = readReleaseConfig(root).ios.admob?.appIdKey ?? DEFAULT_ADMOB_APP_ID_KEY;
  const entry = {
    version: args.version,
    device: args.device,
    locale: args.locale,
    observed: args.observed,
    witness: args.witness,
    notes: args.notes ?? "",
    admobIosAppId: godotSetting(projectGodot, key) ?? "",
    recordedAt: now(),
  };
  const file = path.join(root, ATT_RECORD);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify([...existing, entry], null, 2)}\n`);
  return { ok: true, reason: "", entry, file };
}

export function parseArgs(argv) {
  const o = { list: false, supersede: false, sawIt: false, project: null };
  const flags = {
    "--version": "version",
    "--device": "device",
    "--locale": "locale",
    "--observed": "observed",
    "--witness": "witness",
    "--notes": "notes",
    "--project": "project",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--list") o.list = true;
    else if (a === "--supersede") o.supersede = true;
    else if (a === "--i-saw-it") o.sawIt = true;
    else if (flags[a]) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      o[flags[a]] = v;
    } else throw new Error(`unknown argument: ${a}`);
  }
  return o;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[att-attest] ${e.message}`);
    process.exit(EXIT.unverifiable);
  }
  const root = args.project ? path.resolve(args.project) : repoRootFrom(import.meta.url);
  if (args.list) {
    const all = readAttRecords(root);
    if (!all.length) console.log(`[att-attest] no ATT records at ${ATT_RECORD}`);
    for (const a of all)
      console.log(
        `[att-attest] ${a.superseded ? "(superseded) " : ""}${a.version}  ${a.observed}  ${a.locale}  ${a.device}  witness: ${a.witness}  ${a.recordedAt}`,
      );
    process.exit(EXIT.pass);
  }
  const r = recordAttestation({ root, args });
  if (!r.ok) process.exit(report("att-attest", verdict({ status: "fail", reason: r.reason })));
  console.log(
    `[att-attest] recorded ${r.entry.version} ${r.entry.observed} (${r.entry.witness}) in ${ATT_RECORD}`,
  );
  if (r.entry.observed !== "prompt-shown")
    console.log(
      "[att-attest] NOTE: prompt-absent is a finding — it does not satisfy the preflight, and should not",
    );
  process.exit(EXIT.pass);
}
