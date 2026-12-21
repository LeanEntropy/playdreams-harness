// codex-models-banner — the SessionStart `[models]` lines (through tool-currency-alerts.mjs and
// hooks/banner-fit.mjs). ADVISORY, never a gate, and never a switch: an offer names a model; only
// `models accept` changes what runs. BANNER-SAFE: reads the catalog digest, the policy, the project
// selection and the tool-currency prefs — no network, no spawn.
//   new model     a listed model appeared since the baseline     once per model; dismissible  (offer)
//   recommend     the policy's target differs from the accepted   once per 7 days per (role, target)
//   missing / cli the accepted model is absent from a FRESH, complete, same-identity catalog, or the
//                 CLI is below its minCli                         every startup until fixed (critical)
// Ids for `tool-currency.mjs dismiss|snooze`: models:new:<slug>, models:recommend:<role>,
// models:missing:<role>. Silent until the codex-catalog job has written a digest (codex installed).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { CLI_CACHE_FILE, digestView, readDigest, readJson } from "./lib/codex-catalog.mjs";
import {
  attestationFor,
  currentSelection,
  familyTierOf,
  loadModelsPolicy,
  ROLES,
  unknownFamilyNotice,
  versionBelow,
} from "./lib/codex-models.mjs";
import { NEWER_EVERY_MS, readPrefs, SNOOZE_MAX_DAYS, writePrefs } from "./tool-currency-alerts.mjs";
import { projectContext } from "./tool-detect.mjs";

const roleWord = (role) => role.replace(/^reviewer-/, "");

/** The codex version the banner can know without a spawn: the newest resolved reading, else PATH's. */
function cachedCliVersion(root, fs) {
  const c = readJson(fs, nodePath.join(root, CLI_CACHE_FILE));
  const resolved = Object.values(c?.resolved ?? {}).sort((a, b) =>
    String(b?.checkedAt).localeCompare(String(a?.checkedAt)),
  );
  return resolved[0]?.version ?? c?.tools?.codex?.version ?? null;
}

/** Every [models] condition that holds right now, before silencing. Never throws. */
export function modelItems(root, { fs = nodeFs, now = Date.now() } = {}) {
  try {
    if (!projectContext(root, { fs }).enabled) return [];
    const digest = digestView(readDigest(root, { fs }), now);
    if (!digest) return [];
    const policy = loadModelsPolicy(root, { fs });
    const sel = currentSelection(root, policy, { fs });
    const items = [];
    for (const [slug, n] of Object.entries(digest.notices ?? {})) {
      const m = digest.models.find((x) => x.slug === slug);
      if (m?.hidden) continue;
      const desc = n.description ?? m?.description;
      items.push({
        key: `models:new:${slug}`,
        kind: "offer",
        once: true,
        fingerprint: `new|${slug}`,
        line: `[models] new Codex model on your account: ${slug}${desc ? ` ("${desc}")` : ""}, not evaluated. Ask me to compare it with your reviewer.`,
      });
    }
    for (const role of ROLES) {
      const rec = policy.recommended[role];
      const acc = sel.accepted[role]?.model ?? null;
      if (!rec || rec === acc) continue;
      const att = attestationFor(rec, policy, sel);
      const smoke = policy.evaluations.some((e) => e.model === rec && e.type === "smoke");
      const tag = `${att.label} -> ${att.tier}, ${smoke ? "smoke-checked" : "not evaluated"}`;
      items.push({
        key: `models:recommend:${role}`,
        kind: "offer",
        throttle: `models:recommend:${role}@${rec}`,
        fingerprint: `recommend|${role}|${rec}|${acc ?? ""}`,
        line: `[models] the harness recommends ${rec} for ${roleWord(role)} reviews (${tag}); this project uses ${acc ?? "none"}. Ask me to switch.`,
      });
    }
    // A recommended or accepted model of no known family: the notice once per model (it still runs).
    const named = ROLES.flatMap((r) => [policy.recommended[r], sel.accepted[r]?.model]);
    for (const m of new Set(named.filter(Boolean))) {
      const fam = familyTierOf(m, policy.families);
      if (fam && !fam.known)
        items.push({
          key: `models:family:${m}`,
          kind: "offer",
          once: true,
          fingerprint: `family|${m}`,
          line: `[models] ${unknownFamilyNotice(fam)}`,
        });
    }
    const listed = new Set(digest.models.map((m) => m.slug));
    const cli = cachedCliVersion(root, fs);
    for (const role of ROLES) {
      const acc = sel.accepted[role]?.model;
      if (!acc) continue;
      const min = attestationFor(acc, policy, sel)?.minCli ?? null; // effective: policy vs family
      const base = { key: `models:missing:${role}`, kind: "critical" };
      if (digest.state === "fresh" && !listed.has(acc))
        items.push({
          ...base,
          fingerprint: `missing|${role}|${acc}|catalog`,
          line: `[models] ! your ${roleWord(role)} reviewer ${acc} is not in your current Codex catalog. Ask me to refresh or pick another.`,
        });
      else if (min && cli && versionBelow(cli, min))
        items.push({
          ...base,
          fingerprint: `missing|${role}|${acc}|cli<${min}|${cli}`,
          line: `[models] ! your ${roleWord(role)} reviewer ${acc} needs codex ${min} or later; this machine has ${cli}. Ask me to plan the codex update.`,
        });
    }
    return items;
  } catch {
    return [];
  }
}

const expired = (at, now) => !(Date.parse(at ?? "") > now);
const silenced = (prefs, i, now) =>
  !expired(prefs.snoozed?.[i.key], now) || prefs.dismissed?.[i.key]?.fingerprint === i.fingerprint;

/** { critical, offer } — either null. `record` stamps what was displayed (SessionStart passes true). */
export function modelsBanner(root, { now = Date.now(), fs = nodeFs, record = true } = {}) {
  const out = { critical: null, offer: null };
  try {
    const items = modelItems(root, { fs, now });
    if (!items.length) return out;
    const prefs = readPrefs(root, { fs });
    const shown = { ...prefs.shown };
    const due = (i) =>
      i.once
        ? !shown[i.key]
        : i.throttle
          ? now - (Date.parse(shown[i.throttle] ?? "") || 0) >= NEWER_EVERY_MS
          : true;
    const live = items.filter((i) => !silenced(prefs, i, now) && due(i));
    const crit = live.filter((i) => i.kind === "critical").map((i) => i.line);
    const offers = live.filter((i) => i.kind === "offer");
    if (crit.length) out.critical = crit.join("\n");
    if (offers.length) out.offer = offers.map((i) => i.line).join("\n");
    for (const i of offers) shown[i.throttle ?? i.key] = new Date(now).toISOString();
    if (record && offers.length) writePrefs(root, { ...prefs, shown });
  } catch {
    /* never block a session on model currency */
  }
  return out;
}

/** `tool-currency.mjs dismiss models:…` — until the condition's fingerprint changes. */
export function dismissModel(root, id, { now = Date.now() } = {}) {
  const hits = modelItems(root, { now }).filter((i) => i.key === id);
  if (!hits.length) return { ok: false };
  const prefs = readPrefs(root);
  for (const i of hits)
    prefs.dismissed[i.key] = { fingerprint: i.fingerprint, at: new Date(now).toISOString() };
  writePrefs(root, prefs);
  return { ok: true };
}

/** `tool-currency.mjs snooze models:…` — at most 7 days. */
export function snoozeModel(root, id, days, { now = Date.now() } = {}) {
  const d = Math.min(Math.max(Number.isFinite(days) ? days : SNOOZE_MAX_DAYS, 0), SNOOZE_MAX_DAYS);
  const prefs = readPrefs(root);
  const until = new Date(now + d * 86_400_000).toISOString();
  prefs.snoozed[id] = until;
  writePrefs(root, prefs);
  return { until, days: d };
}

export const isModelsId = (id) => typeof id === "string" && id.startsWith("models:");
