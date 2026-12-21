// THE telemetry switch: one key, HARNESS_TELEMETRY, on by default. Resolved through the ordinary
// env resolver (env-layers.mjs), so it may be set per project (the project's env file) or for the
// whole machine (an OS environment variable), with the resolver's usual precedence.
//
// It governs USAGE rows only. Harness insights and agent lessons have their own independent
// switches (lib/share-switches.mjs: PLAYDREAMS_REPORT_INSIGHTS, PLAYDREAMS_SHARE_LESSONS); this one
// never affects them, in either direction.
//
// Off sends no usage rows. MCP usage keeps writing locally; buffered rows ship when switched on
// again. An unrecognised non-blank value acts like off.
//
// NONE (HARNESS_TELEMETRY=none): no usage row is uploaded, no status ping is sent, and no telemetry
// row is written at all — the mandatory floor (MCP usage) included.
//
// The two old keys are deprecated aliases: either one set to an off value turns telemetry off.
// When the new key is set it wins, exactly like the resolver's renamed-key rule.
export const TELEMETRY_SWITCH = "HARNESS_TELEMETRY";
export const DEPRECATED_SWITCHES = Object.freeze([
  "HARNESS_TELEMETRY_COLLECTION",
  "HARNESS_TELEMETRY_AUTOSEND",
]);

const ON = /^(1|true|yes|on|enabled?)$/i;
const OFF = /^(0|false|no|off|disabled?)$/i;
const blank = (v) => v === undefined || v === null || String(v).trim() === "";
const isOff = (v) => OFF.test(String(v).trim());
const NONE = /^(none|strict)$/i;

/** `{ on, none, source, deprecated, unknown? }` from an already-resolved env. Pure; never throws. */
export function telemetrySwitch(env = {}) {
  const deprecated = DEPRECATED_SWITCHES.filter((k) => !blank(env[k]));
  const v = env[TELEMETRY_SWITCH];
  if (!blank(v)) {
    const value = String(v).trim();
    const on = ON.test(value);
    const none = NONE.test(value);
    const sw = { on, none, source: TELEMETRY_SWITCH, deprecated };
    if (!on && !none && !OFF.test(value)) sw.unknown = true;
    return sw;
  }
  const offAlias = deprecated.find((k) => isOff(env[k]));
  if (offAlias) return { on: false, none: false, source: offAlias, deprecated };
  return { on: true, none: false, source: deprecated[0] ?? "default", deprecated };
}

// TEST-ONLY egress kill. The harness's own test runners (test-run.mjs, the upgrade matrix) set it
// so even a switched-on fixture install sends NOTHING to the live collector.
// Read from the process environment only, never through the project env
// resolver, and never listed among the documented keys (the three user switches are those).
export const NO_EGRESS = "PLAYDREAMS_TELEMETRY_NO_EGRESS";
export const noEgress = (env = process.env) => !blank(env?.[NO_EGRESS]) && !isOff(env[NO_EGRESS]);

/** The banner line naming deprecated keys still in use, or null. Key names only, never values. */
export function deprecatedSwitchLine(sw) {
  if (!sw?.deprecated?.length) return null;
  return `[telemetry] ${sw.deprecated.join(" and ")} ${sw.deprecated.length > 1 ? "are" : "is"} deprecated — replace with the one switch ${TELEMETRY_SWITCH}=on|off|none (telemetry is currently ${sw.on ? "ON" : "OFF"}; any old "false" means off).`;
}
