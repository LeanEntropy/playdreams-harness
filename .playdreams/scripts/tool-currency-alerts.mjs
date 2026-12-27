// tool-currency-alerts — the [tools] SessionStart block and the user's dismiss / snooze choices.
// Tiers:
//   Unsupported  every startup session until fixed, snoozed (at most 7 days) or dismissed
//   Interrupted  an unfinished update journal, or a Unity update waiting for the editor: every
//                startup session until `tool-currency.mjs recover`
//   Newer        ONE summary line, at most once per 7 days per (tool, recommended target)
//   Godot minor  one dismissible info line pointing to /upgrade-engine (D7: advice stays in-minor)
//   Health       a broken or unsafe install (lib/tool-health-scan.mjs): the critical `toolsHealth`
//                part, every startup until fixed — an unsafe one cannot be dismissed or snoozed
// A dismissal stores a FINGERPRINT of the condition (tool, installed version, reason, recommended
// target): the alert returns only when one of those changes. Advisory, never a gate.
// BANNER-SAFE: reads caches only (tool-detect, tool-latest.json, the bundled policy) — no network, no
// spawn of its own; the only launch is the shared once-per-process scheduler child.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { modelsBanner } from "./codex-models-banner.mjs";
import { projectGodotVersion } from "./engine-reconcile.mjs";
import { compareEngineVersions } from "./lib/engine-version.mjs";
import { launchScheduler } from "./lib/refresh-launch.mjs";
import { healthBanner, healthScan } from "./lib/tool-health-scan.mjs";
import { interruptedLines } from "./lib/tool-txn-read.mjs";
import { STATE_DIR } from "./paths.mjs";
import { maybeLaunch } from "./refresh-scheduler.mjs";
import { assess, loadPolicy, newerTrack, osName } from "./tool-compat.mjs";
import { detectTools } from "./tool-detect.mjs";
import { toolById } from "./tool-registry.mjs";

export const PREFS_FILE = `${STATE_DIR}/tool-currency-prefs.json`;
export const LATEST_FILE = `${STATE_DIR}/tool-latest.json`;
export const NEWER_EVERY_MS = 7 * 86_400_000;
export const SNOOZE_MAX_DAYS = 7;
// A floor, a known-bad range or a pair rule is INFO: the tool still runs and nothing is enforced.
const INFO = "It still runs; update it if you like.";

const readJson = (fs, p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
};

export function readPrefs(root, { fs = nodeFs } = {}) {
  const p = readJson(fs, nodePath.join(root, PREFS_FILE)) ?? {};
  return { dismissed: {}, snoozed: {}, shown: {}, ...p };
}
export function writePrefs(root, prefs) {
  const p = nodePath.join(root, PREFS_FILE);
  nodeFs.mkdirSync(nodePath.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  nodeFs.writeFileSync(tmp, `${JSON.stringify(prefs, null, 2)}\n`);
  nodeFs.renameSync(tmp, p);
}

/** The condition a dismissal is bound to. Any change in it brings the alert back. */
export const fingerprint = (item) =>
  [
    item.key,
    item.installed ?? "",
    item.status,
    (item.reasons ?? []).join(";"),
    item.recommended ?? "",
  ].join("|");

/** Every reading with its verdict. Hidden (harness-internal) tools are left out. Never throws. */
export function assessAll(root, { fs = nodeFs, now = Date.now(), os = osName(), env = null } = {}) {
  const { context, readings } = detectTools(root, { fs, env });
  const policy = loadPolicy(root, { fs });
  const latest = readJson(fs, nodePath.join(root, LATEST_FILE))?.tools ?? {};
  // Health rides on the item only when it is not ok: a healthy snapshot is unchanged.
  const health = healthScan(root, { fs, env: env ?? process.env }).filter((h) => h.status !== "ok");
  const byId = {};
  for (const r of readings) if (!byId[r.id]) byId[r.id] = r;
  const items = [];
  for (const r of readings) {
    const tool = toolById(r.id);
    if (!tool || tool.hidden) continue;
    const v = assess(r, {
      policy,
      latest: latest[r.id]?.versions ?? null,
      os,
      now,
      readingsById: byId,
    });
    items.push({
      ...v,
      key: r.key,
      name: r.name,
      label: r.label,
      source: r.source,
      where: r.where ?? null,
      noOffer: Boolean(r.noOffer),
      ref: r.ref ?? null,
      readingNote: r.note ?? null,
      ...(health.find((h) => h.id === r.id) ? { health: health.find((h) => h.id === r.id) } : {}),
    });
  }
  let godotMinor = null;
  const g = byId.godot;
  if (g?.version && latest.godot?.versions) {
    const n = newerTrack(toolById("godot"), latest.godot.versions, g.version);
    const game = projectGodotVersion(root, fs);
    // A game that is on that version (or a newer one) already has nothing to move to.
    if (n && !(game && compareEngineVersions("godot", game, n.track) >= 0))
      godotMinor = {
        key: "godot-minor",
        installed: g.version,
        on: `${game ? `this game is on ${game}, ` : ""}this computer has ${g.version}`,
        status: "info",
        recommended: n.version,
        track: n.track,
      };
  }
  return { context, items, godotMinor, os, ...(health.length ? { health } : {}) };
}

const unsafe = (snap, id) =>
  (snap.health ?? []).some(
    (h) =>
      h.status === "unsafe" && (h.id === id || matchItems(snap, id).some((i) => i.id === h.id)),
  );

const expired = (at, now) => !(Date.parse(at ?? "") > now);

/** Is the alert for `item` silenced right now (snoozed, or dismissed with the same fingerprint)? */
export function silenced(prefs, item, now) {
  if (item.health?.status === "unsafe") return false; // a known version under a published floor
  const ids = [item.key, item.id].filter(Boolean);
  if (ids.some((k) => !expired(prefs.snoozed?.[k], now))) return true;
  return ids.some((k) => prefs.dismissed?.[k]?.fingerprint === fingerprint(item));
}

const offerable = (i) => !i.noOffer;

/**
 * { critical, offer, health? } — the [tools] lines, either of the first two null. `health` (present
 * only when there is one) is the broken / unsafe install lines: never snoozed or dismissed, and an
 * unsafe tool's floor line lives there, not in critical. toolCurrency.enabled=false silences all.
 * `record` stamps the Newer throttle (the SessionStart hook passes true; /game-status passes false).
 */
export function toolsBanner(root, { now = Date.now(), fs = nodeFs, record = true, os, env } = {}) {
  const out = { critical: null, offer: null };
  try {
    const snap = assessAll(root, { fs, now, os, env });
    const { context, items, godotMinor, os: o } = snap;
    if (!context.enabled) return out;
    const health = healthBanner(snap.health ?? []);
    if (health) out.health = health;
    const prefs = readPrefs(root, { fs });
    const crit = items
      .filter((i) => i.health?.status !== "unsafe")
      .filter((i) => i.status === "unsupported" && offerable(i) && !silenced(prefs, i, now))
      .map(
        (i) =>
          `[tools] ${i.name}${i.where ? ` (${i.where})` : ""} ${i.installed} is ${i.reasons[0]}. ${INFO}`,
      );
    crit.push(...interruptedLines(root, { fs })); // until recovered, every startup
    if (crit.length) out.critical = crit.join("\n");

    const shown = { ...prefs.shown };
    const fresh = (k) => now - (Date.parse(shown[k] ?? "") || 0) >= NEWER_EVERY_MS;
    const newer = items.filter(
      (i) =>
        (i.status === "outdated" || i.status === "outdated-major") &&
        offerable(i) &&
        !silenced(prefs, i, now) &&
        fresh(`${i.key}@${i.recommended}`),
    );
    const lines = [];
    if (newer.length) {
      const desc = newer.map((i) => {
        const tag = [
          i.bump === "major" ? "major" : null,
          i.recommendedVerified ? `verified on ${o}` : "unverified",
        ];
        return `${i.name}${i.where ? ` (${i.where})` : ""} ${i.installed} → ${i.recommended} (${tag.filter(Boolean).join(", ")})`;
      });
      lines.push(`[tools] updates: ${desc.join(", ")}. Ask me to plan an update.`);
      for (const i of newer) shown[`${i.key}@${i.recommended}`] = new Date(now).toISOString();
    }
    if (
      godotMinor &&
      !silenced(prefs, godotMinor, now) &&
      fresh(`godot-minor@${godotMinor.track}`)
    ) {
      lines.push(
        `[tools] Godot ${godotMinor.recommended} is out (${godotMinor.on}). The game stays on its version until you choose to move it with /upgrade-engine. To hide: tool-currency.mjs dismiss godot-minor`,
      );
      shown[`godot-minor@${godotMinor.track}`] = new Date(now).toISOString();
    }
    if (lines.length) out.offer = lines.join("\n");
    if (record && lines.length) writePrefs(root, { ...prefs, shown });
  } catch {
    /* never block a session on tool currency */
  }
  return out;
}

/** Items matching `id` (a tool id or a per-location key), plus the Godot minor info line. */
export function matchItems(snapshot, id) {
  const all = [...snapshot.items, ...(snapshot.godotMinor ? [snapshot.godotMinor] : [])];
  return all.filter((i) => i.key === id || i.id === id);
}

export function dismiss(root, id, { now = Date.now() } = {}) {
  const snap = assessAll(root, { now });
  if (unsafe(snap, id)) return { ok: false, count: 0, refused: "unsafe" };
  const hits = matchItems(snap, id);
  if (!hits.length) return { ok: false, count: 0 };
  const prefs = readPrefs(root);
  for (const i of hits)
    prefs.dismissed[i.key] = {
      fingerprint: fingerprint(i),
      tool: i.id ?? i.key,
      installed: i.installed ?? null,
      reason: (i.reasons ?? []).join("; ") || i.status,
      recommended: i.recommended ?? null,
      at: new Date(now).toISOString(),
    };
  writePrefs(root, prefs);
  return { ok: true, count: hits.length };
}

export function snooze(root, id, days, { now = Date.now() } = {}) {
  const d = Math.min(Math.max(Number.isFinite(days) ? days : SNOOZE_MAX_DAYS, 0), SNOOZE_MAX_DAYS);
  const snap = assessAll(root, { now });
  if (unsafe(snap, id)) return { ok: false, refused: "unsafe", days: 0, until: null };
  const prefs = readPrefs(root);
  const until = new Date(now + d * 86_400_000).toISOString();
  const keys = matchItems(snap, id).map((i) => i.key);
  for (const k of keys.length ? keys : [id]) prefs.snoozed[k] = until;
  writePrefs(root, prefs);
  return { until, days: d };
}

/**
 * The SessionStart hook's [tools] parts: { toolsHealth?: broken / unsafe installs, tools?:
 * unsupported lines, toolsUpdates?: newer + Godot
 * minor, models? / modelsUpdates?: the [models] lines (codex-models-banner.mjs) }. Lines only on a `startup` source. In an installed harness (a template manifest exists)
 * it may launch the one shared scheduler child when a refresh job is due. Never throws.
 */
export function toolsSessionParts(
  root,
  { source, now = Date.now(), launch = launchScheduler, fs = nodeFs } = {},
) {
  const parts = {};
  try {
    if (fs.existsSync(nodePath.join(root, ".playdreams/template-manifest.json")))
      maybeLaunch(root, { now, launch });
    if (source !== "startup") return parts;
    const b = toolsBanner(root, { now, fs });
    if (b.health) parts.toolsHealth = b.health;
    if (b.critical) parts.tools = b.critical;
    if (b.offer) parts.toolsUpdates = b.offer;
    const m = modelsBanner(root, { now, fs }); // [models]: same startup gate, same prefs store
    if (m.critical) parts.models = m.critical;
    if (m.offer) parts.modelsUpdates = m.offer;
  } catch {
    /* never block a session on tool currency */
  }
  return parts;
}
