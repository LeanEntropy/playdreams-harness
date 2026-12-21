// The OWNER controls of the Art Studio Settings page (owner request 2026-12-17): the fix budget
// (project default + the active feature's own), skipping the template scan, and clearing an open
// review rejection. The owner's click carries the page key (owner-settings-routes.mjs), so these
// apply at once, with no approval card: the owner IS the one deciding. Each is recorded in the scope
// ledger as the owner's (`ownerActions`, plus the same fields the `!` CLI writes: the feature's
// fixBudget, templateScan skipped-by-user), so audit and telemetry say who decided.
// The agent never reaches these writes: self-unlock-guard denies the CLI/imports, and
// studio_settings_set only LOWERS a fix budget (lowerFixBudget below) and refuses the rest.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  describeFixBudget,
  fixBudgetOf,
  parseFixBudget,
  projectFixBudget,
  setFeatureFixBudget,
  setProjectFixBudget,
  withOwnerAction,
} from "./fix-budget.mjs";
import { ownerEnvValues } from "./lib/owner-env.mjs";
import { clearRejection, openRejection, REVIEW_REJECTIONS_DIR } from "./lib/review-findings.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { loadState, saveState, stampTemplateScan } from "./scope-state.mjs";

export const TEMPLATE_SCAN_ENV = "PLAYDREAMS_TEMPLATE_SCAN";
export const OWNER_ACTIONS = [
  "fix-budget-default",
  "fix-budget",
  "template-scan-skip",
  "rejection-clear",
];
const GATED_ENGINES = new Set(["godot", "unity"]);
const VIA = "studio-settings";
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const statePath = (root) => join(root, SCOPE_STATE);
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function openRejections(root) {
  let names = [];
  try {
    names = readdirSync(join(root, REVIEW_REJECTIONS_DIR));
  } catch {}
  return names
    .filter((n) => n.endsWith(".json"))
    .map((n) => n.slice(0, -5))
    .filter((id) => ID_RE.test(id))
    .map((id) => ({ id, ...openRejection(root, id) }))
    .filter((r) => r.open)
    .map((r) => ({
      feature: r.id,
      verdict: r.verdict ?? null,
      at: r.at ?? null,
      damaged: !!r.damaged,
    }));
}

/** What Settings (Owner controls) and studio_settings_get show. */
export function describeOwnerSettings(root, opts = {}) {
  const s = loadState(statePath(root));
  const skip = (opts.env ?? ownerEnvValues(root, [TEMPLATE_SCAN_ENV]))[TEMPLATE_SCAN_ENV];
  const status = s ? (s.templateScan?.status ?? "pending") : null;
  return {
    ledger: Boolean(s),
    fixBudget: describeFixBudget(s, { root, env: opts.env }),
    templateScan: {
      status,
      gated: Boolean(s) && GATED_ENGINES.has(s.engine?.engine ?? "godot"),
      envVar: TEMPLATE_SCAN_ENV,
      envSkip: /^skip(ped)?$/i.test(String(skip?.value ?? skip ?? "").trim()),
      notes: s?.templateScan?.notes ?? null,
    },
    rejections: openRejections(root),
    recent: (s?.ownerActions ?? []).slice(-5).reverse(),
  };
}

const needState = (root) => {
  const s = loadState(statePath(root));
  if (!s) throw fail(409, "NO_LEDGER", "no scope-state.json yet: run /new-game first");
  return s;
};
const nOf = (v) => (v === null || v === undefined || v === "" ? null : v);

/**
 * The owner's action (page key already checked by the caller). body: { action, n?, feature? }.
 * Returns the Settings view after it. Throws { status, code } on a refusal; nothing is written then.
 */
export function applyOwnerAction(root, body, { now = new Date() } = {}) {
  const action = body?.action;
  if (!OWNER_ACTIONS.includes(action))
    throw fail(400, "BAD_ACTION", `action is one of ${OWNER_ACTIONS.join(", ")}`);
  const s = needState(root);
  const at = now.toISOString();
  let next;
  if (action === "fix-budget-default")
    next = setProjectFixBudget(s, nOf(body.n), { via: VIA, now });
  else if (action === "fix-budget")
    next = setFeatureFixBudget(s, body.feature, nOf(body.n), { via: VIA, now });
  else if (action === "template-scan-skip") {
    if ((s.templateScan?.status ?? "pending") !== "pending")
      throw fail(409, "ALREADY_DECIDED", `the template scan is already ${s.templateScan.status}`);
    const stamped = stampTemplateScan(
      s,
      { status: "skipped-by-user", notes: "skipped by the owner in Studio Settings" },
      () => at,
    );
    next = withOwnerAction(stamped, { action, via: VIA }, at);
  } else {
    const id = body.feature;
    const r = ID_RE.test(String(id ?? "")) ? openRejection(root, id) : { open: false };
    if (!r.open) throw fail(404, "NO_REJECTION", `${id ?? "?"} has no open review rejection`);
    clearRejection(root, id);
    next = withOwnerAction(s, { action, feature: id, verdict: r.verdict ?? null, via: VIA }, at);
  }
  saveState(next, statePath(root));
  return describeOwnerSettings(root);
}

/**
 * The AGENT's only fix-budget change (studio_settings_set): a LOWER budget, applied at once like a
 * lower spend limit. `feature` null = the project default. A raise, a clear or anything else is
 * refused 403 OWNER_ONLY naming the owner's controls.
 */
export function lowerFixBudget(root, { feature = null, value }, { now = new Date() } = {}) {
  const p = parseFixBudget(value);
  if (!p.ok) throw fail(400, "BAD_VALUE", `fix budget: ${p.reason}`);
  const s = needState(root);
  const current = feature ? fixBudgetOf(s, { root }) : projectFixBudget(s, { root }).n;
  if (!(p.n < current)) throw fail(403, "OWNER_ONLY", OWNER_ONLY_TEXT);
  const via = "studio-chat";
  const next = feature
    ? setFeatureFixBudget(s, feature, p.n, { via, now })
    : setProjectFixBudget(s, p.n, { via, now });
  next.ownerActions.at(-1).by = "agent";
  saveState(next, statePath(root));
  return describeOwnerSettings(root);
}

export const OWNER_ONLY_TEXT =
  "only the owner raises a fix budget, skips the template scan or clears a review rejection: " +
  "Art Studio Settings > Owner controls, or .env (PLAYDREAMS_FIX_BUDGET, PLAYDREAMS_TEMPLATE_SCAN=skip). " +
  "Ask the user; a lower fix budget is the one change a tool may make.";
