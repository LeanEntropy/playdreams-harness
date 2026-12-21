// The Claude Code terminal's budget decisions, run by hooks/prompt-record.mjs on a submitted prompt.
//   - A decision is the whole prompt `approve | decline | delete <code>`, where the code is a secret
//     only the human saw (budget-confirm.mjs: shown on the studio Settings page, a page-key route,
//     blanked in captures; stored only as a slow hash). Nothing the agent can see or type names it:
//     not the request id (`approve budget <id>` is refused here; it is the studio chat's form, where
//     the page key proves the tab), not a bare "yes", not text in a nested session it started.
//   - The prompt hook BLOCKS a code prompt, so the code never reaches the model's context.
//   - Defence in depth only: the decision is also refused from a nested or non-interactive Claude
//     session (budget-session.mjs).
//   - A request this Claude process filed is announced once at the human's next prompt (its change,
//     who asked, who filed, and where to get the code); the announcement carries no code.
//   - The prompt that triggered a request never decides it (budget-requests.mjs sameMessage).
import { budgetCommand, codeReply } from "./budget-command.mjs";
import { matchCode } from "./budget-confirm.mjs";
import {
  applyRequest,
  deleteRequest,
  editRequests,
  listRequests,
  rejectRequest,
} from "./budget-requests.mjs";
import { notTopLevel } from "./budget-session.mjs";
import { askedByText, askedLabel, changeSummary, filedByText } from "./budget-text.mjs";
import { humanActorId, ownerLogin } from "./lib/human-identity.mjs";

export const ANNOUNCE_MS = 10 * 60_000;
const DECIDE = { approve: applyRequest, reject: rejectRequest, delete: deleteRequest };
const DID = { approve: "applied", reject: "declined", delete: "deleted" };
const HOW =
  "To decide it here, open the studio Settings page, click Terminal code on the request and type `approve <code>` (or decline / delete). Or click Approve there.";
const line = (r) =>
  `${changeSummary(r)} (${askedLabel(r).toLowerCase()} ${askedByText(r)}; filed by ${filedByText(r)}; ${r.id})`;

function decide(root, id, decision, { who, at }) {
  try {
    const r = DECIDE[decision](root, id, {
      actor: who,
      route: "claude-chat",
      source: { promptAt: at.getTime() },
      now: at,
    }).request;
    return {
      ok: true,
      message: `[budget] ${DID[decision]} ${id}: ${changeSummary(r)} (by ${who})`,
    };
  } catch (e) {
    return { ok: false, message: `[budget] ${id} was not ${DID[decision]}: ${e?.message ?? e}` };
  }
}

/**
 * One submitted prompt → { ok, message, code? } or null. `code: true` marks a code prompt: the hook
 * blocks it so the code never reaches the model. `pid` is the Claude Code process (env CLAUDE_PID);
 * `session()` → why this is not an interactive top-level session, or null (budget-session.mjs).
 */
export function terminalBudget(
  root,
  { prompt, pid = null, now = new Date(), login, env = {}, session },
) {
  const at = now instanceof Date ? now : new Date(now);
  const reply = codeReply(prompt);
  if (reply) {
    const out = (o) => ({ ...o, code: true });
    const why = (session ?? (() => notTopLevel({ pid, env })))();
    if (why) return out({ ok: false, message: `[budget] nothing decided: ${why}. ${HOW}` });
    const id = matchCode(root, reply.code, at);
    if (!id)
      return out({
        ok: false,
        message: `[budget] That code matches no waiting request (wrong, used or older than 10 minutes). ${HOW}`,
      });
    const who = humanActorId(login !== undefined ? login : ownerLogin(), "human:chat");
    return out(decide(root, id, reply.decision, { who, at }));
  }
  const cmd = budgetCommand(prompt);
  if (cmd)
    return {
      ok: false,
      message: `[budget] ${cmd.id} was not ${DID[cmd.decision]}: in the terminal a decision needs the confirm code, not the id. ${HOW}`,
    };
  if (!pid) return null;
  // Announce, once, what this process filed and nobody was told about yet.
  const fresh = listRequests(root, at).filter(
    (r) =>
      r.status === "pending" &&
      r.trigger?.pid === pid &&
      !r.everShown &&
      at - Date.parse(r.createdAt) <= ANNOUNCE_MS,
  );
  if (!fresh.length) return null;
  const ids = new Set(fresh.map((r) => r.id));
  editRequests(root, (rows) => {
    for (const r of rows) if (ids.has(r.id)) r.everShown = true;
    return true;
  });
  return {
    ok: true,
    message: `[budget] Budget request waiting for you: ${fresh.map(line).join("; ")}. ${HOW}`,
  };
}
