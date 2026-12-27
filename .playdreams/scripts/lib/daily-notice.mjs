// Once-a-day notices: a harness update is available, or the last update's post-update steps never
// finished. Shown at SessionStart or at the first Stop after a long idle, once per local day per
// project; an escalated update shows at every non-compact SessionStart. No cross-window lock.
// Fail-open: every export returns null / empty on any error and never throws.
// Async because the migration check loads post-update.mjs lazily (it is heavier than this path).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveHarnessVersion } from "../harness-status.mjs";
import { inHarnessRepo } from "../paths.mjs";
import { isNewer, maybeRefresh, readCache } from "../update-check.mjs";
import { localDay, readStamp, recordActivity, writeStamp } from "./notice-stamp.mjs";

export const IDLE_MS = 1_800_000;
const ESCALATE_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const ESCALATE_BEHIND = 3;
const FORCE = /^(1|true|yes|on)$/i;

export const FORCED_TEXT =
  "[PlayDreams] Notice check (HARNESS_NOTICE_FORCE is set): this line is a test of the on-screen notice channel.";

const forced = (env) => FORCE.test(String(env?.HARNESS_NOTICE_FORCE ?? "").trim());

/** ON-SCREEN ONLY (systemMessage, never additionalContext): each "[PlayDreams]" prefix becomes a
 * bright "●" marker and a bold "PlayDreams" label — pink (bright magenta), red when escalated. The
 * rest is unchanged, so dropping the colour is a one-line fallback. NO_COLOR set (any value) -> plain. */
export function colorNotice(text, { escalated = false, env = process.env } = {}) {
  if (!text || env?.NO_COLOR !== undefined) return text;
  const c = escalated ? "91" : "95";
  return text.replace(
    /^\[PlayDreams\]/gm,
    () => `\x1b[${c}m●\x1b[0m \x1b[1;${c}mPlayDreams\x1b[0m`,
  );
}

// A release date `YYYY-MM-DD` as LOCAL midnight (the day rule is local too); null when unparseable.
function releaseTime(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date ?? ""));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null;
}

function updateNotice(root, now, installed) {
  const cache = readCache(root);
  if (!isNewer(cache.latest, installed)) return null;
  const releases = Array.isArray(cache.releases) ? cache.releases : null;
  const missed = (releases ?? []).filter((r) => isNewer(r?.version, installed));
  const behind = releases ? missed.length : null;
  const security = missed.some((r) => r?.security === true);
  const times = missed.map((r) => releaseTime(r?.date)).filter((t) => t !== null);
  const stale = times.length > 0 && now - Math.min(...times) >= ESCALATE_AGE_MS;
  const escalated = security || (behind ?? 0) >= ESCALATE_BEHIND || stale;
  return { latest: String(cache.latest), installed, behind, security, escalated };
}

// A first install (`fresh`) is reported only once its steps FAILED: until then they are still running
// in the background, and nothing was updated.
async function migrationNotice(root) {
  try {
    const { postStepsPending, STAMP_REL } = await import("../post-update.mjs");
    const p = postStepsPending(root);
    if (!p?.pending) return null;
    if (!p.fresh) return { version: p.version };
    const s = JSON.parse(readFileSync(join(root, STAMP_REL), "utf8")); // absent: not finished yet
    return s.ok === false && s.commit === p.commit ? { version: p.version, fresh: true } : null;
  } catch {
    return null;
  }
}

/** What is pending for this project: an update and/or an unfinished migration. Never throws. */
export async function pendingNotices(root, { now = Date.now(), installed } = {}) {
  const none = { update: null, migration: null };
  try {
    if (inHarnessRepo(root)) return none;
    const have = installed ?? resolveHarnessVersion(root);
    let update = null;
    try {
      update = have ? updateNotice(root, now, String(have)) : null;
    } catch {
      update = null;
    }
    return { update, migration: await migrationNotice(root) };
  } catch {
    return none;
  }
}

/** The notice lines for `pending`, joined by newlines; null when nothing is pending. */
export function noticeText(pending) {
  const lines = [];
  const u = pending?.update;
  if (u) {
    const extra = `${u.behind ? `, ${u.behind} releases behind` : ""}${u.security ? ", includes a security fix" : ""}`;
    lines.push(
      `[PlayDreams] Harness update available: v${u.latest} (you have v${u.installed}${extra}). Run /update-playdreams-harness`,
    );
  }
  const m = pending?.migration;
  if (m) {
    const what = m.fresh
      ? "Harness setup not finished: a finishing step of the install failed"
      : `Harness update not finished: post-update steps for v${m.version} have not completed`;
    lines.push(`[PlayDreams] ${what}. Run: node .playdreams/scripts/post-update.mjs`);
  }
  return lines.length ? lines.join("\n") : null;
}

/** SessionStart: the daily notice (or an escalated update every non-compact session).
 * `migrationRunning`: the post-update backstop already started the steps this session, so the
 * migration is not reported (the update part is unaffected). */
export async function sessionStartNotice(
  root,
  { source, now = Date.now(), env = process.env, pending, migrationRunning = false } = {},
) {
  try {
    const day = readStamp(root).day;
    recordActivity(root, now);
    if (forced(env)) return colorNotice(FORCED_TEXT, { env });
    if (source === "compact") return null;
    const found = pending ?? (await pendingNotices(root, { now }));
    const p = migrationRunning ? { ...found, migration: null } : found;
    const text = noticeText(p);
    if (!text) return null;
    const today = localDay(now);
    if (day === today && !p?.update?.escalated) return null;
    writeStamp(root, { day: today });
    return colorNotice(text, { escalated: p?.update?.escalated === true, env });
  } catch {
    return null;
  }
}

/** Stop: the daily notice at the first turn end whose prompt followed a long idle. */
export async function stopNotice(
  root,
  { now = Date.now(), env = process.env, canShow = true, pending, spawnRefresh } = {},
) {
  try {
    if (forced(env) && canShow) return colorNotice(FORCED_TEXT, { env });
    maybeRefresh(root, { now, ...(spawnRefresh ? { spawnRefresh } : {}) });
    const stamp = readStamp(root);
    const today = localDay(now);
    const idle = stamp.idleMs == null || stamp.idleMs >= IDLE_MS;
    if (!canShow || !idle || stamp.day === today) return null;
    const p = pending ?? (await pendingNotices(root, { now }));
    const text = noticeText(p);
    if (!text) return null;
    writeStamp(root, { day: today });
    return colorNotice(text, { escalated: p?.update?.escalated === true, env });
  } catch {
    return null;
  } finally {
    recordActivity(root, now);
  }
}
