// The typed budget decision every human surface shares: the Claude Code terminal prompt
// (hooks/prompt-record.mjs) and the studio chat box (live-stream.mjs). A whole message that is
// exactly `approve budget <id>`, `decline budget <id>` or `delete budget <id>` (the studio chat,
// with the page key); `approve <code>` is the terminal's form (budget-terminal.mjs). Builtins only: the prompt
// hook loads it on every prompt.
export const BUDGET_COMMAND_RE = /^(approve|decline|delete) budget (bgt_[0-9a-f]{16})$/;
const DECISION = { approve: "approve", decline: "reject", delete: "delete" };
const norm = (text) =>
  String(text ?? "")
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, "");

/** `text` → { id, decision: approve | reject | delete, verb } or null. */
export function budgetCommand(text) {
  const m = BUDGET_COMMAND_RE.exec(norm(text));
  return m ? { id: m[2], decision: DECISION[m[1]], verb: m[1] } : null;
}

// The terminal decides only with a confirm code the human alone saw (budget-confirm.mjs, shown on
// the studio Settings page): the whole prompt is `approve | decline | delete <code>`. A bare "yes"
// or a request id never counts there: the agent can steer the one and read the other.
export const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no 0/o, 1/l/i
export const CODE_LENGTH = 8;
const CODE_REPLY_RE = new RegExp(`^(approve|decline|delete) ([${CODE_ALPHABET}]{${CODE_LENGTH}})$`);
/** `text` → { decision: approve | reject | delete, code } or null. */
export function codeReply(text) {
  const m = CODE_REPLY_RE.exec(norm(text));
  return m ? { decision: DECISION[m[1]], code: m[2] } : null;
}
