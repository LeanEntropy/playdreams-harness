// The sharing switch beside HARNESS_TELEMETRY. Two INDEPENDENT switches govern what leaves the
// machine; an explicit value of one never affects the other's stream (the one link: THE OPT-OUT
// INHERITANCE below, for an UNSET insights switch):
//   HARNESS_TELEMETRY (lib/telemetry-switch.mjs)  usage rows: telemetry, costs, runs, Companion
//                                                  decisions/replies, studio charges, capability
//                                                  reports and the reporting-status ping.
//   PLAYDREAMS_REPORT_INSIGHTS                     the `insights` stream: harness insights,
//                                                  sent without the project's name.
// It defaults ON (recommended), except where telemetry was already switched off; `off` withholds
// only that stream's upload: its local log keeps writing and the rows ship when it is switched on
// again. An unrecognised non-blank value acts like off, exactly as HARNESS_TELEMETRY does. Resolved
// through the ordinary env resolver (the caller passes the resolved env): per project in .env, or
// machine-wide as an OS variable. Pure.
//
// Agents learn per project only. Lessons, project memory and research are never uploaded and have no
// switch; a PLAYDREAMS_SHARE_LESSONS left in a settings file is ignored and shown nowhere.
import { telemetrySwitch } from "./telemetry-switch.mjs";

export { LESSONS_SHARING_ENABLED, LESSONS_SWITCH } from "./sharing-frozen.mjs";

export const INSIGHTS_SWITCH = "PLAYDREAMS_REPORT_INSIGHTS";

// The upload streams HARNESS_TELEMETRY governs (every cursor stream but insights).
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
// set the insights switch gets it OFF, so nobody who opted out starts sending anything. An
// explicit value always wins. Everyone else defaults on.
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

/** Retired switches: ignored when a settings file still holds one, and listed by no surface. */
export const HIDDEN_SHARE_KEYS = Object.freeze(["PLAYDREAMS_SHARE_LESSONS"]);

/** `{ insights, insightsUnknown?, insightsInherited? }` from an already-resolved env. */
export function shareFlags(env = {}) {
  const i = shareSwitch(env, INSIGHTS_SWITCH);
  return {
    insights: i.on,
    ...(i.unknown ? { insightsUnknown: true } : {}),
    ...(i.inherited ? { insightsInherited: true } : {}),
  };
}

/** Keys page fields for the insights switch's row when its default is inherited off; {} otherwise. */
export function shareRowDefault(key, env = {}) {
  if (key !== INSIGHTS_SWITCH) return {};
  const d = shareDefault(env);
  return d.inherited ? { default: "off", defaultText: "off", defaultNote: d.note } : {};
}

/**
 * The upload streams a loadFlags() result allows, as a Set. Usage streams need HARNESS_TELEMETRY
 * on (not off, not none); `insights` follows only its own switch. A flags object without the
 * insights field (an older caller) reads it as its default, on.
 */
export function allowedStreams(flags = {}) {
  const out = new Set();
  if (flags.on === true && !flags.none) for (const s of USAGE_STREAMS) out.add(s);
  if (flags.insights !== false) out.add("insights");
  return out;
}

/** True when any stream may upload (so the disclosure is owed and the sync has work). */
export const anyUpload = (flags) => allowedStreams(flags).size > 0;

/**
 * From the raw OS env only (the flush hooks' cheap pre-check, before the sync resolves the full
 * config): whether an insights upload may be wanted.
 */
export const shareMayUpload = (env = process.env) => shareFlags(env).insights;

/** Banner lines for a share switch with an unrecognised value. Key names only, never values. */
export const shareSwitchLines = (flags = {}) =>
  flags.insightsUnknown
    ? [`[telemetry] ${INSIGHTS_SWITCH} has an unrecognised value, treated as off. Use on or off.`]
    : [];
