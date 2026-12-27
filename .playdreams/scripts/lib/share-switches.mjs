// The two sharing switches beside HARNESS_TELEMETRY. Three INDEPENDENT switches govern what leaves
// the machine; an explicit value of one never affects another's stream (the one link: THE OPT-OUT
// INHERITANCE below, for an UNSET share switch):
//   HARNESS_TELEMETRY (lib/telemetry-switch.mjs)  usage rows: telemetry, costs, runs, Companion
//                                                  decisions/replies, studio charges, capability
//                                                  reports and the reporting-status ping.
//   PLAYDREAMS_SHARE_LESSONS                       the `knowledge` stream: consented agent lessons,
//                                                  anonymised (lib/telemetry-knowledge.mjs).
//   PLAYDREAMS_REPORT_INSIGHTS                     the `insights` stream: harness insights,
//                                                  sent without the project's name.
// Both new switches default ON (recommended), except where telemetry was already switched off
// (THE OPT-OUT INHERITANCE below); `off` withholds only that stream's upload — its local
// log keeps writing and the rows ship when it is switched on again. An unrecognised non-blank value
// acts like off, exactly as HARNESS_TELEMETRY does. Resolved through the ordinary env resolver (the
// caller passes the resolved env): per project in .env, or machine-wide as an OS variable. Pure.
//
// LESSON SHARING IS PAUSED (owner decision, every distribution): agent learning comes back once it
// is done right. While LESSONS_SHARING_ENABLED is false, lessons never upload whatever
// PLAYDREAMS_SHARE_LESSONS says, and the switch is offered nowhere (Keys page, disclosure, banner,
// env-sync seeding: HIDDEN_SHARE_KEYS). Flip this ONE constant to re-enable all of it.
import { telemetrySwitch } from "./telemetry-switch.mjs";

export const LESSONS_SHARING_ENABLED = false;

export const LESSONS_SWITCH = "PLAYDREAMS_SHARE_LESSONS";
export const INSIGHTS_SWITCH = "PLAYDREAMS_REPORT_INSIGHTS";

// The upload streams HARNESS_TELEMETRY governs (every cursor stream but insights and knowledge).
export const USAGE_STREAMS = Object.freeze([
  "telemetry",
  "costs",
  "runs",
  "decisions",
  "replies",
  "studio",
]);

const ON = /^(1|true|yes|on|enabled?)$/i;
const OFF = /^(0|false|no|off|disabled?)$/i;
const blank = (v) => v === undefined || v === null || String(v).trim() === "";

// THE OPT-OUT INHERITANCE (owner decision): a project that already switched usage telemetry off
// (HARNESS_TELEMETRY off / none / an unrecognised value, or a deprecated alias set off) and has NOT
// set a share switch gets that switch OFF, so nobody who opted out starts sending anything. An
// explicit value of a share switch always wins. Everyone else defaults on.
export const INHERITED_NOTE = "because HARNESS_TELEMETRY is off";

/** `{ value: "on"|"off", inherited, note }`: what an UNSET share switch resolves to in `env`. */
export function shareDefault(env = {}) {
  const inherited = !telemetrySwitch(env).on;
  return inherited
    ? { value: "off", inherited, note: INHERITED_NOTE }
    : { value: "on", inherited, note: "" };
}

/** `{ on, unknown?, inherited? }` for one share switch. Pure; never throws. */
export function shareSwitch(env = {}, key) {
  const v = env?.[key];
  if (blank(v)) return shareDefault(env).inherited ? { on: false, inherited: true } : { on: true };
  const value = String(v).trim();
  if (ON.test(value)) return { on: true };
  return OFF.test(value) ? { on: false } : { on: false, unknown: true };
}

/** The share switches no settings surface (Keys page, env-sync seeding) may list. */
export const HIDDEN_SHARE_KEYS = Object.freeze(LESSONS_SHARING_ENABLED ? [] : [LESSONS_SWITCH]);

/**
 * `{ lessons, insights, lessons|insights Unknown?/Inherited? }` from an already-resolved env.
 * `lessonsEnabled` false (the default while sharing is paused): lessons are off and their switch
 * is not read, so it draws no warning either.
 */
export function shareFlags(env = {}, { lessonsEnabled = LESSONS_SHARING_ENABLED } = {}) {
  const l = lessonsEnabled ? shareSwitch(env, LESSONS_SWITCH) : { on: false };
  const i = shareSwitch(env, INSIGHTS_SWITCH);
  return {
    lessons: l.on,
    insights: i.on,
    ...(l.unknown ? { lessonsUnknown: true } : {}),
    ...(i.unknown ? { insightsUnknown: true } : {}),
    ...(l.inherited ? { lessonsInherited: true } : {}),
    ...(i.inherited ? { insightsInherited: true } : {}),
  };
}

/** Keys page fields for a share switch's row whose default is inherited off; {} otherwise. */
export function shareRowDefault(key, env = {}) {
  if (key !== LESSONS_SWITCH && key !== INSIGHTS_SWITCH) return {};
  const d = shareDefault(env);
  return d.inherited ? { default: "off", defaultText: "off", defaultNote: d.note } : {};
}

/**
 * The upload streams a loadFlags() result allows, as a Set. Usage streams need HARNESS_TELEMETRY
 * on (not off, not none); `insights` and `knowledge` follow only their own switch. A flags object
 * without the share fields (an older caller) reads them as their default: insights on, lessons
 * LESSONS_SHARING_ENABLED.
 */
export function allowedStreams(flags = {}) {
  const out = new Set();
  if (flags.on === true && !flags.none) for (const s of USAGE_STREAMS) out.add(s);
  if (flags.insights !== false) out.add("insights");
  if (flags.lessons ?? LESSONS_SHARING_ENABLED) out.add("knowledge");
  return out;
}

/** True when any stream may upload (so the disclosure is owed and the sync has work). */
export const anyUpload = (flags) => allowedStreams(flags).size > 0;

/**
 * From the raw OS env only (the flush hooks' cheap pre-check, before the sync resolves the full
 * config): whether a lessons or insights upload may be wanted.
 */
export function shareMayUpload(env = process.env, opts = {}) {
  const f = shareFlags(env, opts);
  return f.lessons || f.insights;
}

/** Banner lines for a share switch with an unrecognised value. Key names only, never values. */
export function shareSwitchLines(flags = {}) {
  const lines = [];
  for (const [key, bad] of [
    [LESSONS_SWITCH, flags.lessonsUnknown],
    [INSIGHTS_SWITCH, flags.insightsUnknown],
  ])
    if (bad)
      lines.push(`[telemetry] ${key} has an unrecognised value, treated as off. Use on or off.`);
  return lines;
}
