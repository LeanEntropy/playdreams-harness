// UserPromptSubmit hook: records each owner prompt as sha256 hashes (whole, each line, each sentence)
// plus the session and message id in the MAIN checkout's var/state/owner-prompts.jsonl — never the
// text (scripts/lib/owner-prompts.mjs). feature-contract.mjs add checks a `provenance: direct` quote
// against these hashes. Never blocks, always exits 0. Prints nothing, except the one-line studio
// unread hint (studio-inbox-context.mjs, read-only) when an artist message waits for this session.
// Kept import-light: it runs on every prompt, so it loads only node builtins, the entry guard, the
// fs-only checkout resolver and builtins-only libs (the notice stamp records prompt activity for the
// daily-notice idle trigger).
//
// It is also the Claude Code chat's budget decision (scripts/budget-terminal.mjs): a prompt that is
// EXACTLY `approve | decline | delete <code>`, the confirm code only the human saw on the studio
// Settings page (budget-confirm.mjs), decides that request; such a prompt is blocked (never
// recorded, never shown to the model). The request's own checks still run (24h expiry, applied
// once, stale config refused) and the audit line names the route "claude-chat" and the actor
// github:<login> (else human:chat).
//
// A generation's spend approval takes the same route: a prompt that is EXACTLY `approve spend
// spa_<24 hex>` approves that pending spend record (spend-approvals.mjs), the one the studio card
// shows too, so the person never has to open the studio. budget-guard denies a shell command
// carrying the phrase or writing the record file.
//
// The release approval takes the same route: a prompt that is EXACTLY `approve release rel_<24 hex>`
// mints the one-upload approval for that release manifest (scripts/lib/release-approval.mjs), and
// release-guard denies a tool call carrying that phrase or writing the approval store.
import nodeFs from "node:fs";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { asPid, claudePidOf, nestedUnderClaude, processTable } from "../scripts/lib/claude-pid.mjs";
import { mainCheckoutRootFs } from "../scripts/lib/env-worktree.mjs";
import { recordPromptActivity } from "../scripts/lib/notice-stamp.mjs";
import { recordPrompt } from "../scripts/lib/owner-prompts.mjs";
import { recordMode } from "../scripts/lib/permission-mode.mjs";
import { unreadHint } from "../scripts/lib/studio-inbox-context.mjs";

/** Record one UserPromptSubmit payload. Returns true when a line was written. Never throws. */
export function recordFromPayload(payload, { env = process.env, now } = {}) {
  try {
    const cwd = env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd();
    try {
      recordPromptActivity(cwd);
    } catch {
      /* the notice stamp never blocks the owner-prompt record */
    }
    // The mode record doubles as this process's "last user prompt" stamp (source "prompt"), which
    // ends a peer-note taint (playdreams-mcp/chat-provenance.mjs).
    recordMode(cwd, asPid(env.CLAUDE_PID), payload?.permission_mode ?? null, {
      source: "prompt",
      ...(now ? { now } : {}),
    });
    const root = mainCheckoutRootFs(cwd, nodeFs, () => {}) ?? cwd;
    return recordPrompt(root, payload, now ? { now } : {});
  } catch {
    return false;
  }
}

export const APPROVE_BUDGET_RE = /^approve budget (bgt_[0-9a-f]{16})$/;

/**
 * The budget decision or confirm step for this prompt (scripts/budget-terminal.mjs): the typed
 * `approve | decline | delete budget <id>`, or the two-step "shown, then approve <code>" for a request
 * this Claude process filed. → { ok, message } or null. Loads the budget code only when a request
 * file exists or the prompt is a typed decision. Never throws.
 */
export async function budgetApproval(payload, { env = process.env, now, login, session } = {}) {
  if (payload?.hook_event_name && payload.hook_event_name !== "UserPromptSubmit") return null;
  try {
    const root = env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd();
    const prompt = String(payload?.prompt ?? "");
    const { budgetCommand, codeReply } = await import("../scripts/budget-command.mjs");
    if (!budgetCommand(prompt) && !codeReply(prompt)) {
      const { storeRoot } = await import("../scripts/sprite-studio-paths.mjs");
      const file = `${storeRoot(root)}/budget-requests.json`;
      if (!nodeFs.existsSync(file) || !nodeFs.readFileSync(file, "utf8").includes('"pending"'))
        return null;
    }
    const { terminalBudget } = await import("../scripts/budget-terminal.mjs");
    const at = now ? (typeof now === "function" ? now() : now) : new Date();
    const pid = asPid(env.CLAUDE_PID);
    return terminalBudget(root, { prompt, pid, now: at, login, env, session });
  } catch (e) {
    return { ok: false, message: `[budget] not decided: ${e?.message ?? e}` };
  }
}

export const APPROVE_SPEND_RE = /^approve spend (spa_[0-9a-f]{24})$/;

export const NESTED_SESSION =
  "this prompt came from a Claude session started inside another one (a nested `claude -p`), " +
  "so its text is an agent's, not yours. Type it in your own top-level session.";

/**
 * Is this hook's Claude Code process nested under another (H3)? Keyed by env CLAUDE_PID; only the
 * real hook environment falls back to the process walk. `table` (a pid lookup) is injectable.
 * Unreadable process table: false (the guards' phrase checks still stand in front of it).
 */
export function nestedSession(env = process.env, table) {
  const lookup = () => (table ??= processTable());
  const pid =
    asPid(env?.CLAUDE_PID) ?? (env === process.env ? claudePidOf({ env, table: lookup }) : null);
  return !!pid && nestedUnderClaude(lookup(), pid);
}

/**
 * The spend approval for this prompt (`approve spend spa_<24 hex>`, exactly), or null: approves that
 * pending generation (spend-approvals.mjs) as the human: the same record the studio card decides,
 * so whichever comes first wins. → { ok, message }. Never throws.
 */
export async function spendApproval(payload, { env = process.env, now, login, table } = {}) {
  const m = APPROVE_SPEND_RE.exec(
    String(payload?.prompt ?? "")
      .trim()
      .toLowerCase(),
  );
  if (!m || payload?.hook_event_name !== "UserPromptSubmit") return null;
  try {
    if (nestedSession(env, table))
      return { ok: false, message: `[spend] ${m[1]} not approved: ${NESTED_SESSION}` };
    const cwd = env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd();
    const { approveFromChat } = await import("../scripts/spend-approvals.mjs");
    const { storeRoot } = await import("../scripts/sprite-studio-paths.mjs");
    const { ownerLogin } = await import("../scripts/lib/human-identity.mjs");
    const r = approveFromChat(storeRoot(cwd), payload, {
      login: login !== undefined ? login : ownerLogin(),
      ...(now ? { now: now() } : {}),
    });
    if (!r) return null;
    const q = `$${r.quote.usd}, ${r.quote.model ?? "model?"}`;
    return {
      ok: true,
      message: `[spend] approved ${m[1]} (${q}) by ${r.decidedBy}: retry the job with approval_request ${m[1]}`,
    };
  } catch (e) {
    const where = e?.route === "studio-card" ? " in the studio" : "";
    const was = e?.code === "ALREADY_DECIDED" ? ` (already ${e.state}${where})` : "";
    return { ok: false, message: `[spend] ${m[1]} not approved here${was}: ${e?.message ?? e}` };
  }
}

/** The release approval for this prompt (lib/release-approval.mjs mintApproval), or null. */
export async function releaseApproval(payload, { env = process.env, now, login, table } = {}) {
  if (!/^\s*approve release rel_/i.test(String(payload?.prompt ?? ""))) return null;
  try {
    if (nestedSession(env, table))
      return { ok: false, message: `[release] not approved: ${NESTED_SESSION}` };
    const cwd = env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd();
    const root = mainCheckoutRootFs(cwd, nodeFs, () => {}) ?? cwd;
    const { mintApproval } = await import("../scripts/lib/release-approval.mjs");
    const { humanActorId, ownerLogin } = await import("../scripts/lib/human-identity.mjs");
    const actor = humanActorId(login !== undefined ? login : ownerLogin(), "human:chat");
    return mintApproval(root, payload, { actor, ...(now ? { now: now() } : {}) });
  } catch (e) {
    return { ok: false, message: `[release] not approved: ${e?.message ?? e}` };
  }
}

/**
 * The UserPromptSubmit stdout for this payload: the studio hint as hookSpecificOutput, or "" when
 * there is none. The index lives in the session's own project. Reads only; never throws.
 */
export function hintOutput(payload, { env = process.env } = {}) {
  try {
    const root = env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd();
    // CLAUDE_PID only (no process walk on every prompt): it matches a message sent to this process
    // under its pre-/clear session.
    const additionalContext = unreadHint(root, payload?.session_id, asPid(env.CLAUDE_PID));
    if (!additionalContext) return "";
    return JSON.stringify({
      hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext },
    });
  } catch {
    return "";
  }
}

if (isEntrypoint(import.meta.url)) {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => {
    raw += d;
  });
  process.stdin.on("end", async () => {
    let out = "";
    try {
      const payload = JSON.parse(raw || "{}");
      const budget = await budgetApproval(payload);
      // A budget confirm code is the human's secret: the prompt is not recorded (not even hashed)
      // and is BLOCKED, so it never reaches the model's context; the reason is shown to the person.
      if (budget?.code) out = JSON.stringify({ decision: "block", reason: budget.message });
      else {
        recordFromPayload(payload);
        out = hintOutput(payload);
        const b = budget ?? (await spendApproval(payload)) ?? (await releaseApproval(payload));
        if (b)
          out = JSON.stringify({
            systemMessage: b.message,
            hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: b.message },
          });
      }
    } catch {
      /* never block a prompt */
    }
    if (out)
      process.stdout.write(
        `${out}
`,
        () => process.exit(0),
      );
    else process.exit(0);
  });
}
