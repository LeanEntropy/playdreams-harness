// SessionStart lines about telemetry health (session-banner.mjs prints them): the deprecated
// switch keys still in use, and a central upload that keeps failing. Key NAMES only, never values.
// Never throws — a banner line must not block a session. Also the one-time disclosure (below).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { anyUpload, shareSwitchLines } from "./lib/share-switches.mjs";
import { deprecatedSwitchLine, TELEMETRY_SWITCH } from "./lib/telemetry-switch.mjs";
import { LAST_SYNC, readJsonSafe, STATE_DIR } from "./paths.mjs";
import { loadFlags } from "./telemetry.mjs";

// One failure is noise (a laptop offline); two in a row is worth one line.
export const FAILURE_BANNER_AFTER = 2;

/** The upload-failure line from a last-sync.json record, or null. Pure. */
export function failureLine(last) {
  const n = Number(last?.consecutiveFailures ?? 0);
  if (last?.ok !== false || n < FAILURE_BANNER_AFTER) return null;
  const err = String(last.err ?? "unknown error").slice(0, 120);
  return `[telemetry] central upload failed ${n} times in a row (last: ${err} at ${last.ts ?? "?"}). Rows stay local and retry; details in ${LAST_SYNC}.`;
}

export function telemetryBannerLines(root = ".", { env } = {}) {
  const lines = [];
  try {
    const flags = loadFlags(root, env ?? { ...process.env });
    if (flags.unknown) {
      lines.push(
        `[telemetry] ${TELEMETRY_SWITCH} has an unrecognised value, treated as off. Use on, off or none.`,
      );
    }
    lines.push(...shareSwitchLines(flags));
    const dep = deprecatedSwitchLine(flags);
    if (dep) lines.push(dep);
  } catch {
    /* never block the banner */
  }
  try {
    const fail = failureLine(readJsonSafe(nodePath.join(root, LAST_SYNC)));
    if (fail) lines.push(fail);
  } catch {
    /* never block the banner */
  }
  return lines;
}

// The one-time telemetry disclosure. Telemetry is on by default, so a project is told — once, on
// screen — what is sent, where it goes and the exact off switch BEFORE its first upload:
// telemetry-sync.mjs holds every upload (status ping included) until the record below exists.
// Shown by the SessionStart dispatcher (systemMessage) and printed by the installer. The record
// lives in the project (.playdreams/var/state/), never outside it. Never throws.

export const DISCLOSURE_FILE = `${STATE_DIR}/telemetry-disclosure.json`;
// rev 2: three independent switches. Lessons and insights no longer follow HARNESS_TELEMETRY, so a
// project that switched telemetry off is told again before they upload.
export const DISCLOSURE_REV = 2; // bump when what is collected changes materially: shows again
export const OFF_LINE =
  "HARNESS_TELEMETRY=off sends no usage rows (MCP usage still logs locally); HARNESS_TELEMETRY=none also stops local telemetry logging. PLAYDREAMS_REPORT_INSIGHTS=off and PLAYDREAMS_SHARE_LESSONS=off stop those uploads; both keep logging locally. If you already set HARNESS_TELEMETRY to off or none, insights and lessons stay off too unless you set their switch to on. Set any of them in this project's .env, in Art Studio > Keys, or as an OS environment variable for every project.";

export const DISCLOSURE_LINES = Object.freeze([
  "[PlayDreams] This project shares three things, each ON by default, each with its own independent switch: a value you set for one never changes the other two.",
  "  Usage telemetry (HARNESS_TELEMETRY): harness usage events (which skills, scripts, gates and MCP tools ran, pass/fail, timings), image-generation cost rows, the project folder name, a random project id, engine/genre/stage and the harness version. It helps the maintainer see which parts of the harness work for real game projects.",
  "  Harness insights (PLAYDREAMS_REPORT_INSIGHTS): short notes the agents write when the harness fails. They carry the project's name or its git remote address. Recommended: on. Insights get harness bugs fixed.",
  "  Agent lessons (PLAYDREAMS_SHARE_LESSONS): uploads agent lessons nominated for the shared knowledge base, without the project's name (a hashed project token instead). Recommended: on.",
  "  Scrubbed first: file paths are cut to file names, free-text notes are dropped, e-mails, your git user name and secret-like strings are replaced. Your game's source files, assets and design documents are never uploaded.",
  "  Where: the PlayDreams collector (playdreams-telemetry.civentropy.workers.dev), readable only by the maintainer. Full field list: TELEMETRY.md in the harness repo.",
  `  ${OFF_LINE}`,
]);

/** True once the disclosure (current revision) was shown in any of `roots`. */
export function disclosureShown(...roots) {
  return roots
    .filter(Boolean)
    .some((r) => (readJsonSafe(nodePath.join(r, DISCLOSURE_FILE))?.rev ?? 0) >= DISCLOSURE_REV);
}

export function recordDisclosure(root, { now = new Date(), via = "session" } = {}) {
  try {
    const p = nodePath.join(root, DISCLOSURE_FILE);
    nodeFs.mkdirSync(nodePath.dirname(p), { recursive: true });
    nodeFs.writeFileSync(
      p,
      `${JSON.stringify({ rev: DISCLOSURE_REV, shownAt: now.toISOString(), via })}\n`,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * The disclosure text when it is still owed, recording it as shown; otherwise null. Not owed when
 * already shown, when all three switches are off (nothing is ever sent), or inside a test
 * process (NODE_TEST_CONTEXT / PLAYDREAMS_TEST_CHILD) unless the caller passes `env` explicitly.
 * A record that cannot be written returns null too: a notice that would repeat every session is
 * worse than none, and without the record the sync keeps holding uploads.
 */
export function disclosureOnce(root, { env, switchState, now } = {}) {
  try {
    const e = env ?? process.env;
    if (!env && (e.NODE_TEST_CONTEXT || e.PLAYDREAMS_TEST_CHILD)) return null;
    if (switchState && !anyUpload(switchState)) return null; // all three off: nothing is sent
    if (disclosureShown(root)) return null;
    if (!recordDisclosure(root, { now })) return null;
    return DISCLOSURE_LINES.join("\n");
  } catch {
    return null;
  }
}
