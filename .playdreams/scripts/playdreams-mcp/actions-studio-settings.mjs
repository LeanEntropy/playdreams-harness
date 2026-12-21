// The Settings page from the chat (plan 2026-11-20 §10, X0). studio_settings_get returns what the
// Settings page shows (the budget and video GET routes' bodies). studio_settings_set changes them
// under the page's own rules, never more loosely:
//   - lowering a spend limit or a model budget applies at once (under the costLedger lock, audited
//     with route "studio-chat");
//   - a first budget, raise or off files a budget request: the owner approves it on the card,
//     in Settings or by chat (budget-requests.mjs), exactly as an agent's `budget request`;
//   - the video host (`video.wanProvider`) changes only after the owner's Yes to the server's own
//     chat question, bound like the trash's (trash-confirm.mjs, purpose "settings"): a second call
//     with confirm_ask_id applies it while the setting is still the one the question showed;
//   - Ignored folders (art-ignored-folders.mjs) take add / remove / reset and apply at once;
//   - Owner controls (settings-owner.mjs): only a LOWER fix budget applies; the rest is OWNER_ONLY.
// Both entries are `read` scope: they write only the home's config and ledger, never a checkout.
import { createHash } from "node:crypto";
import { describeIgnoredFolders, setIgnoredFolders } from "../art-ignored-folders.mjs";
import { studioProvenance } from "../budget-provenance.mjs";
import {
  appendAudit,
  createRequest,
  expireStale,
  pendingRequests,
  readHistory,
} from "../budget-requests.mjs";
import {
  describeLimits,
  describeModelBudgets,
  raisedKeys,
  rawOf,
  readConfig,
  spendToDate,
  validateChanges,
  withBudgetLock,
  withChanges,
  writeCostLedger,
} from "../budget-settings.mjs";
import { describe } from "../budget-text.mjs";
import { catalogueModels } from "../model-budget-catalogue.mjs";
import { WAN_PROVIDER_IDS } from "../video-providers/wan-select.mjs";
import { describeVideoSettings, writeWanProviderSetting } from "../video-settings.mjs";
import { actorFor, actorLabel } from "./art-actor.mjs";
import { envMissing, envPresence } from "./env-settings-view.mjs";
import { applyOwner, ownerChange, ownerView } from "./settings-owner.mjs";
import { applyShots, SHOTS_KEY, shotsChange, shotsView } from "./settings-shots.mjs";
import { hostBindings, YES } from "./trash-confirm.mjs";

export const VIDEO_KEY = "video.wanProvider";
export const FOLDERS_KEY = "artStudio.ignoredFolders";
const PURPOSE = "settings";
// Env writes are owner-only (owner decision 2026-11-30): no tool sets a key, secret or not.
const OWNER_ONLY_ENV =
  "Keys are set by the owner on the Keys page. Open it with studio_open route keys.";
const isEnvKey = (key) => /^[A-Z_][A-Z0-9_]{0,63}$/.test(key) || /^env\./i.test(key);
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const REFUSED = {
  NOT_CONFIRMED: "the owner has not answered Yes to that question in the Studio chat",
  CONFIRM_EXPIRED: "that question is more than 10 minutes old: ask again",
  CONFIRM_USED: "that question was already used: ask again",
  TRASH_CHANGED: "the setting changed since the question was asked: ask again",
};

function homeOf(deps) {
  const home = deps?.studio?.repoRoot ?? deps?.home ?? null;
  if (!home) throw fail(409, "NO_PROJECT", "no project root is mounted");
  return home;
}
const envOf = (deps) => deps?.env ?? process.env;
const nowOf = (deps) => new Date((deps?.now ?? Date.now)());

/** What Settings shows: the budget GET body's limits, budgets, spend, pending, plus the video section. */
export function settingsView(deps) {
  const home = homeOf(deps);
  const at = nowOf(deps);
  expireStale(home, at);
  const modelBudgets = describeModelBudgets(home, envOf(deps), catalogueModels(), at);
  const spend = spendToDate(home, at);
  // Requests and history read as the page shows them (budget-text.mjs: who asked, who filed).
  const said = (r) => describe(r, { spend, modelBudgets });
  return {
    limits: describeLimits(home, envOf(deps)),
    ...{ modelBudgets, spend, pending: pendingRequests(home, at).map(said) },
    budgetHistory: readHistory(home, { limit: 20 }).entries.map(said),
    video: describeVideoSettings(home, deps?.studio?.cfg?.secretsPresent ?? {}),
    ignoredFolders: describeIgnoredFolders(home),
    screenshots: shotsView(home, deps?.envSnapshot ?? envOf(deps)), // settings-shots.mjs
    owner: ownerView(home), // fix budget, template scan, review rejections (settings-owner.mjs)
    // Keys: names, group and set / unset only; no value, layer, class or path (Keys plan G2), plus
    // the unset names a composed MCP server requires, by group.
    env: envPresence(home, { osEnv: deps?.envSnapshot ?? envOf(deps) }),
    envMissing: envMissing(home, { osEnv: deps?.envSnapshot ?? envOf(deps) }),
  };
}

/** The kind of change a Settings key takes: "spend" | "ownerAsk" | "folders" | "shots" | null. */
export function settingKind(key) {
  if (key === VIDEO_KEY) return "ownerAsk";
  if (key === FOLDERS_KEY) return "folders";
  if (key === SHOTS_KEY) return "shots";
  try {
    validateChanges({ [key]: 0 });
    return "spend";
  } catch {
    return null;
  }
}

/** The change list as { spend: { key: usd | null }, video: provider | null | undefined, folders }. */
function parse(changes) {
  const spend = {};
  let video;
  let folders;
  for (const c of changes) {
    if (settingKind(c.key) === "folders") {
      if (["usd", "off", "value"].some((k) => c[k] !== undefined) || folders)
        throw fail(400, "BAD_ARGS", `${FOLDERS_KEY} takes add, remove or reset, once`);
      folders = { add: c.add, remove: c.remove, reset: c.reset === true };
      continue;
    }
    const given = ["usd", "off", "value"].filter((k) => c[k] !== undefined);
    if (given.length !== 1)
      throw fail(400, "BAD_ARGS", `${c.key}: give exactly one of usd, off or value`);
    if (isEnvKey(c.key)) throw fail(403, "OWNER_ONLY_ENV", OWNER_ONLY_ENV);
    const kind = settingKind(c.key);
    if (!kind) throw fail(400, "UNKNOWN_SETTING", `${c.key} is not a Settings key`);
    if (kind === "ownerAsk") {
      if (c.value === undefined) throw fail(400, "BAD_ARGS", `${VIDEO_KEY} takes value`);
      if (c.value !== "" && !WAN_PROVIDER_IDS.includes(c.value))
        throw fail(
          400,
          "BAD_VALUE",
          `${VIDEO_KEY} is ${WAN_PROVIDER_IDS.join(" or ")} ("" clears)`,
        );
      video = c.value || null;
    } else {
      if (c.value !== undefined) throw fail(400, "BAD_ARGS", `${c.key} takes usd or off`);
      if (c.off === false) throw fail(400, "BAD_ARGS", `${c.key}: off is true or absent`);
      spend[c.key] = c.off ? null : c.usd;
    }
  }
  if (video !== undefined && Object.keys(spend).length)
    throw fail(400, "BAD_ARGS", "change the video host in a call of its own");
  if (folders && (video !== undefined || Object.keys(spend).length))
    throw fail(400, "BAD_ARGS", "change Ignored folders in a call of its own");
  return { spend, video, folders };
}

function applySpend(home, spend, { reason, actor, at, prov }) {
  const valid = validateChanges(spend);
  // The lower is decided and written under the one costLedger lock; the raise's request file takes
  // the same (non-reentrant) lock itself, so it is filed after.
  const { applied, raise } = withBudgetLock(home, () => {
    const { ledger } = readConfig(home);
    const raised = new Set(raisedKeys(ledger, withChanges(ledger, valid)));
    const lower = {};
    const up = {};
    for (const [k, v] of Object.entries(valid)) (raised.has(k) ? up : lower)[k] = v;
    const done = {};
    if (Object.keys(lower).length) {
      const { before, after } = writeCostLedger(home, lower);
      for (const k of Object.keys(lower)) {
        done[k] = rawOf(after, k).value;
        const was = rawOf(before, k);
        const entry = { event: "edited", key: k, from: was.value, fromDefault: !was.present };
        entry.to = done[k];
        appendAudit(home, { ...entry, actor, route: "studio-chat", requestId: null }, at);
      }
    }
    return { applied: done, raise: up };
  });
  const requested = Object.keys(raise).length
    ? createRequest(home, { changes: raise, reason, ...prov, now: at })
    : null;
  return { applied, requested };
}

const digestOf = (value, current) =>
  createHash("sha256")
    .update(JSON.stringify([VIDEO_KEY, value, current]))
    .digest("hex");

function videoStep(home, value, a, deps, meta) {
  const chat = deps?.chat;
  if (typeof chat?.ask !== "function" || typeof chat.askAnswer !== "function")
    throw fail(
      409,
      "NO_STUDIO_CHAT",
      "the video host changes only after the owner's Yes: open the Studio",
    );
  const binds = deps.settingsConfirm ?? deps.trashConfirm ?? hostBindings;
  const now = (deps.now ?? Date.now)();
  const current = describeVideoSettings(home).setting;
  const digest = digestOf(value, current);
  if (!a.confirm_ask_id) {
    if (typeof meta?.chatId !== "string")
      throw fail(400, "CHAT_ID_REQUIRED", "pass chat_id: the artist message asking for the change");
    const question = `Switch the Wan 2.2 video host to ${value ?? "the default"}?`;
    const { askId } = chat.ask(meta.linkId, {
      chatId: meta.chatId,
      question,
      options: [YES, "No"],
    });
    binds.bind(askId, { purpose: PURPOSE, digest, at: now });
    return { ok: false, code: "CONFIRM_REQUIRED", ask_id: askId, question };
  }
  const answer = chat.askAnswer(a.confirm_ask_id)?.answer ?? null;
  const verdict = binds.check(a.confirm_ask_id, { purpose: PURPOSE, digest, now, answer });
  if (verdict !== "ok") {
    const code = verdict === "TRASH_CHANGED" ? "SETTING_CHANGED" : verdict;
    throw fail(409, code, REFUSED[verdict] ?? verdict);
  }
  writeWanProviderSetting(home, value);
  return { ok: true, applied: { [VIDEO_KEY]: value }, requested: null };
}

function setSettings(a, deps, meta) {
  const home = homeOf(deps);
  if (shotsChange(a.changes) !== undefined) return applyShots(home, a.changes, deps, settingsView);
  if (ownerChange(a.changes) !== undefined) return applyOwner(home, a.changes, deps, settingsView);
  const { spend, video, folders } = parse(a.changes);
  if (folders) {
    const applied = { [FOLDERS_KEY]: setIgnoredFolders(home, folders) };
    return { ok: true, applied, requested: null, settings: settingsView(deps) };
  }
  if (video !== undefined) return videoStep(home, video, a, deps, meta);
  if (a.confirm_ask_id)
    throw fail(400, "BAD_ARGS", "confirm_ask_id belongs to a video host change");
  const who = actorFor(meta, { chat: deps.chat, login: deps.login ?? (() => null) });
  const actor = actorLabel(who);
  // Asked by the artist only when the call answers a live artist message (never from `reason`).
  const prov = studioProvenance(who, actor, meta?.chatId);
  const reason = a.reason ?? "asked in the Studio chat";
  const out = applySpend(home, spend, { reason, actor, at: nowOf(deps), prov });
  return { ok: true, ...out, settings: settingsView(deps) };
}

const CHANGE = {
  type: "object",
  properties: {
    key: {
      type: "string",
      maxLength: 160,
      description: `limits[].key, modelBudgets[].key, ${VIDEO_KEY}, ${FOLDERS_KEY}, ${SHOTS_KEY} or fixBudget.*`,
    },
    add: {
      type: "array",
      maxItems: 50,
      items: { type: "string", maxLength: 240 },
      description: "folders to ignore (a bare name matches at any depth)",
    },
    remove: {
      type: "array",
      maxItems: 50,
      items: { type: "string", maxLength: 240 },
      description: "folders to scan",
    },
    reset: { type: "boolean", description: "back to the defaults" },
    usd: { type: "number", minimum: 0, description: "new limit, USD" },
    off: { type: "boolean", description: "true = off (a raise)" },
    value: { type: "string", maxLength: 32, description: `${VIDEO_KEY}: a provider id, "" clears` },
  },
  required: ["key"],
  additionalProperties: false,
};

export const STUDIO_SETTINGS_ACTIONS = [
  {
    name: "studio_settings_get",
    kind: "domain",
    scope: "read",
    paid: false,
    destructive: false,
    button: false,
    description:
      "Settings page: limits, model budgets, spend, requests, history, video host, ignored folders, screenshot retention, owner controls, set env keys (names). envOverride: .env wins.",
    schema: { type: "object", properties: {}, additionalProperties: false },
    handler: (_a, deps) => ({ ok: true, ...settingsView(deps) }),
  },
  {
    name: "studio_settings_set",
    kind: "domain",
    scope: "read", // writes the home's config only, never a checkout (see the header)
    paid: false,
    destructive: false,
    button: false,
    // Decided in code (setSettings): a raise becomes a budget request; studio-parity reads this.
    ownerRules: ["budgetRequest"],
    description:
      'Change Settings as the page does. changes: [{ key, usd|off|value }]. Raises, off, first budgets and daily pre-approval file an owner request (requested, pass reason); lower limits apply now (applied). video.wanProvider (runcomfy|dashscope|"") returns CONFIRM_REQUIRED + ask_id (Yes/No on chat_id); retry with confirm_ask_id. Alone in a call: artStudio.ignoredFolders (add/remove/reset: true), screenshots.retention (value: n|"off"|""), fixBudget.default|feature.<id> (lower only). Other owner controls: OWNER_ONLY. Env keys: the Keys page. Codes: _art-studio.md 7d',
    schema: {
      type: "object",
      properties: {
        changes: { type: "array", minItems: 1, maxItems: 40, items: CHANGE },
        reason: { type: "string", maxLength: 500, description: "why the raise" },
        confirm_ask_id: { type: "string", pattern: "^ask_[0-9a-f]{12}$" },
      },
      required: ["changes"],
      additionalProperties: false,
    },
    handler: setSettings,
  },
];
