// The terminal's budget confirm code: a secret only the human sees. The studio Settings page asks for
// one (a page-key route, so only the artist's own tab) and shows it in a node captures blank
// (data-pd-secret); the human types `approve <code>` / `decline <code>` / `delete <code>` in the
// Claude Code chat, and the prompt hook (budget-terminal.mjs) checks it here.
//   - The plaintext exists only in that one HTTP response: never on disk, in a log, the history,
//     budget.mjs output or any tool result. The request stores a salted scrypt hash (listRequests
//     strips it), so even a read of the store cannot be turned into the code in useful time.
//   - Valid CODE_TTL_MS after it was shown, single-use (decideRequest drops it), and MAX_TRIES wrong
//     codes across all requests clear every live code (show a new one).
// This, not the process-tree check or the shell guards, is what keeps an agent from deciding: a
// nested session or a forged environment cannot type a code it never saw.
import { randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { CODE_ALPHABET as ALPHABET, CODE_LENGTH } from "./budget-command.mjs";
import { editRequests, statusOf } from "./budget-requests.mjs";

export const CODE_TTL_MS = 10 * 60_000;
export const MAX_TRIES = 5;
const CODE_RE = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);
const SCRYPT = { N: 2 ** 14, r: 8, p: 1 };

const hashOf = (code, salt) => scryptSync(`${code}`, Buffer.from(salt, "hex"), 32, SCRYPT);

/** A fresh code for pending request `id` (replacing any earlier one) → the code, or null. */
export function issueCode(root, id, now = new Date()) {
  const code = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join(
    "",
  );
  const salt = randomBytes(16).toString("hex");
  const hash = hashOf(code, salt).toString("hex");
  const ok = editRequests(root, (all) => {
    const r = all.find((x) => x.id === id);
    if (!r || statusOf(r, now.getTime()) !== "pending") return false;
    r.confirm = { salt, hash, at: now.toISOString(), tries: 0 };
    return true;
  });
  return ok ? code : null;
}

/**
 * The pending request whose live code is `code` → its id, or null. A miss counts against every live
 * code; MAX_TRIES misses clear them all.
 */
export function matchCode(root, code, now = new Date()) {
  const t = String(code ?? "").toLowerCase();
  if (!CODE_RE.test(t)) return null;
  let id = null;
  editRequests(root, (all) => {
    const live = all.filter(
      (r) =>
        r.confirm &&
        statusOf(r, now.getTime()) === "pending" &&
        now.getTime() - Date.parse(r.confirm.at) <= CODE_TTL_MS,
    );
    for (const r of live) {
      const want = Buffer.from(r.confirm.hash, "hex");
      if (want.length === 32 && timingSafeEqual(hashOf(t, r.confirm.salt), want)) id = r.id;
    }
    if (id) {
      delete all.find((r) => r.id === id).confirm; // used once, whatever the decision then does
      return true;
    }
    for (const r of live) {
      r.confirm.tries = (r.confirm.tries ?? 0) + 1;
      if (r.confirm.tries >= MAX_TRIES) delete r.confirm;
    }
    return live.length > 0;
  });
  return id;
}
