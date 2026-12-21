// The studio's Settings routes and budget-request cards, mounted in the host worker ahead of the
// Companion (studio-app.mjs). The human-only bar is the approval card's: a write needs the PAGE KEY,
// which only the host worker and the artist's browser hold (approvals.mjs), plus the page gate
// (token, exact Host and Origin, JSON). The page key lives in the running host's memory, so a tab
// from an earlier host cannot write. The link token alone (all a session could ever read) only
// reads, whatever host generation the tab last saw: a read is never gated on the generation.
//   GET  /api/settings/budget[?history=N]  (token) → { limits, modelBudgets, spend, pending, audit,
//        history (newest first, N entries, default 20, max 500), historyTotal, viewer }
//   POST /api/settings/budget  (page key)  { changes: { key: usd | null }, confirm? } → writes ONLY
//        costLedger; a big raise (off, doubled, +$100) answers 409 CONFIRM_REQUIRED until confirm.
//        A model's monthly cap is the key `perModelMonthlyUsd.<model id>` (model-budget.mjs).
//   POST /api/settings/budget  (page key)  { terminalCode: "bgt_…" } → { code }: a fresh confirm
//        code for the Claude Code terminal (budget-confirm.mjs), shown to the human only.
// Budget requests (budget-requests.mjs) join the studio's approval cards: decide(id) is the
// /api/approve/bgt_… seam (approve, reject = Decline, delete; body.via "settings" names the Settings
// page as the route, else the chat card), cards() feeds the chat's pending list, and tick() pushes a card for a
// request filed while the page is open (the file's mtime, polled by the host's 1 s ticker).
import { statSync } from "node:fs";
import { CODE_TTL_MS, issueCode } from "../budget-confirm.mjs";
import {
  appendAudit,
  applyRequest,
  deleteRequest,
  expireStale,
  listRequests,
  pendingRequests,
  REQUEST_ID_RE,
  readAudit,
  readHistory,
  rejectRequest,
  requestsPath,
  statusOf,
} from "../budget-requests.mjs";
import {
  configLimit,
  describeLimits,
  describeModelBudgets,
  isBigRaise,
  rawOf,
  readConfig,
  spendToDate,
  validateChanges,
  withBudgetLock,
  writeCostLedger,
} from "../budget-settings.mjs";
import { askedByText, askedLabel, changeSummary, describe, filedByText } from "../budget-text.mjs";
import { humanActorId, humanLabel } from "../lib/human-identity.mjs";
import { catalogueModels } from "../model-budget-catalogue.mjs";
import { checkRequest, secretsMatch } from "../sprite-studio-auth.mjs";
import { BUDGET_ROUTE, PAGE_KEY_HEADER } from "./approvals.mjs";
import { readJson } from "./live-json.mjs";
import { sendJson } from "./live-stream.mjs";

export { BUDGET_ROUTE };
export const isBudgetRequestId = (id) => typeof id === "string" && REQUEST_ID_RE.test(id);
const deny = (res, status, code, error) => sendJson(res, status, { ok: false, code, error });
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

/** The CAS snapshot for the changed keys only, each { present: boolean, value: number | null }. */
function expectOf(raw, changes) {
  if (!raw || typeof raw !== "object") return undefined;
  const out = {};
  for (const k of Object.keys(changes)) {
    const e = raw[k];
    if (!e || typeof e.present !== "boolean") continue;
    out[k] = { present: e.present, value: e.present ? (e.value ?? null) : null };
  }
  return out;
}

const CARD_STATE = { applied: "approved", rejected: "declined" };
const DECIDE = { approve: applyRequest, reject: rejectRequest, delete: deleteRequest };

/** A budget request as an approval card (studio-approval.js renders kind "budget"). */
export function budgetCard(r, now = Date.now()) {
  return {
    requestId: r.id,
    name: "budget raise",
    kind: "budget",
    state: CARD_STATE[statusOf(r, now)] ?? statusOf(r, now),
    quote: { usd: 0, model: null, count: null },
    expiresAt: r.expiresAt,
    budget: {
      change: changeSummary(r),
      reason: r.reason,
      requester: `${askedLabel(r).toLowerCase()} ${askedByText(r)}; filed by ${filedByText(r)}`,
    },
  };
}
// Where a card decision came from: the Settings buttons, the typed chat command, else the card.
const ROUTE_OF = { settings: "settings-page", "studio-chat": "studio-chat-typed" };

/**
 * createBudgetRoutes({ ctx, repoRoot, broadcast, login, env, now }) → { handle, decide, cards,
 * tick }. `ctx` = { port, token, pageKey }; `login` the human's GitHub login or null.
 */
export function createBudgetRoutes({
  ctx,
  repoRoot,
  broadcast = () => {},
  login = null,
  env = {},
  now = Date.now,
}) {
  const actor = () => humanActorId(login, "human:studio-ui");
  const push = (r) => {
    try {
      broadcast("approval", budgetCard(r, now()));
    } catch {}
  };
  const gate = (req, { keyed }) => {
    const a = checkRequest(req, { port: ctx.port, token: ctx.token });
    if (!a.ok) return a;
    if (keyed && !secretsMatch(req.headers[PAGE_KEY_HEADER], ctx.pageKey))
      return {
        ok: false,
        status: 403,
        code: "BAD_PAGE_KEY",
        error: "this route needs the page key",
      };
    return { ok: true };
  };
  const view = (url = "") => {
    expireStale(repoRoot, new Date(now()));
    const limit = new URLSearchParams(String(url).split("?")[1] ?? "").get("history") ?? 20;
    const h = readHistory(repoRoot, { limit });
    const b = base();
    const said = (e) => describe(e, b);
    const pending = b.pending.map((r) => describe(r, b));
    return { ...b, pending, history: h.entries.map(said), historyTotal: h.total };
  };
  const base = () => ({
    limits: describeLimits(repoRoot, env),
    modelBudgets: describeModelBudgets(repoRoot, env, catalogueModels(), new Date(now())),
    spend: spendToDate(repoRoot, new Date(now())),
    pending: pendingRequests(repoRoot, new Date(now())),
    audit: readAudit(repoRoot, 20),
    viewer: { label: humanLabel(login), actor: actor() },
  });

  // Read, check and write under the ONE costLedger lock (withBudgetLock), so a request applied from
  // the chat or a terminal meanwhile is never overwritten. `expect` (the page's snapshot of the keys
  // it changes, { key: { present, value } }) is a CAS belt: a moved value answers 409 STALE.
  // The view is built after the lock is released (expireStale takes the same, non-reentrant lock).
  const save = (body, url) => {
    withBudgetLock(repoRoot, () => saveLocked(body));
    return { ok: true, ...view(url) };
  };
  function saveLocked(body) {
    const changes = validateChanges(body?.changes);
    const expect = expectOf(body?.expect, changes);
    const { ledger } = readConfig(repoRoot);
    const big = Object.entries(changes)
      .filter(([k, v]) =>
        isBigRaise(configLimit(k, ledger), v === null ? Number.POSITIVE_INFINITY : v),
      )
      .map(([k]) => k);
    if (big.length && body?.confirm !== true)
      throw Object.assign(
        fail(409, "CONFIRM_REQUIRED", `confirm the big raise of ${big.join(", ")}`),
        {
          keys: big,
        },
      );
    const { before, after } = writeCostLedger(repoRoot, changes, { expect });
    const at = new Date(now());
    for (const k of Object.keys(changes))
      appendAudit(
        repoRoot,
        {
          event: "edited",
          key: k,
          from: rawOf(before, k).value,
          fromDefault: !rawOf(before, k).present,
          to: rawOf(after, k).value,
          actor: actor(),
          route: "settings-page",
          requestId: null,
        },
        at,
      );
  }

  // The terminal confirm code (budget-confirm.mjs): the plaintext exists only in this page-key
  // response, never on disk, in a log or a tool result; the page shows it in a capture-blanked node.
  const terminalCode = (b) => {
    if (!REQUEST_ID_RE.test(b.terminalCode))
      throw fail(400, "BAD_REQUEST_ID", "a budget request id is bgt_ and 16 hex digits");
    const code = issueCode(repoRoot, b.terminalCode, new Date(now()));
    if (!code) throw fail(409, "NOT_PENDING", "that request is no longer waiting");
    return { ok: true, requestId: b.terminalCode, code, validMinutes: CODE_TTL_MS / 60_000 };
  };
  const seen = { mtime: -1, states: new Map() };
  return {
    async handle(req, res) {
      if ((req.url ?? "").split("?")[0] !== BUDGET_ROUTE) return false;
      const m = req.method;
      if (m !== "GET" && m !== "POST") {
        deny(res, 405, "BAD_METHOD", "GET or POST");
        return true;
      }
      const a = gate(req, { keyed: m === "POST" });
      if (!a.ok) {
        deny(res, a.status, a.code, a.error);
        return true;
      }
      try {
        if (m === "GET") sendJson(res, 200, { ok: true, ...view(req.url) });
        else {
          const b = await readJson(req, 16 * 1024);
          if (!b) deny(res, 400, "BAD_JSON", "the body must be a JSON object");
          else if (typeof b.terminalCode === "string") sendJson(res, 200, terminalCode(b));
          else sendJson(res, 200, save(b, req.url));
        }
      } catch (e) {
        sendJson(res, e?.status ?? 500, {
          ok: false,
          code: e?.code ?? "ERROR",
          error: e?.status ? e.message : "failed",
          ...(e?.keys ? { keys: e.keys } : {}),
        });
      }
      return true;
    },
    /** POST /api/approve/bgt_… (the page-key route): the human's Approve, Decline or Delete. */
    decide(id, body) {
      const d = body?.decision;
      if (!Object.hasOwn(DECIDE, d ?? ""))
        throw fail(400, "BAD_DECISION", "decision must be approve, reject or delete");
      const route = ROUTE_OF[body?.via] ?? "studio-card";
      const r = DECIDE[d](repoRoot, id, { actor: actor(), route, now: new Date(now()) }).request;
      push(r);
      return { ok: true, requestId: id, state: budgetCard(r, now()).state };
    },
    cards: () => pendingRequests(repoRoot, new Date(now())).map((r) => budgetCard(r, now())),
    /** Push a card for every request whose status changed since the last tick. */
    tick() {
      let mtime = 0;
      try {
        mtime = statSync(requestsPath(repoRoot)).mtimeMs;
      } catch {}
      if (mtime === seen.mtime) return;
      const first = seen.mtime === -1;
      seen.mtime = mtime;
      for (const r of listRequests(repoRoot, new Date(now()))) {
        const was = seen.states.get(r.id);
        seen.states.set(r.id, r.status);
        if (!first && was !== r.status) push(r);
      }
    },
  };
}
