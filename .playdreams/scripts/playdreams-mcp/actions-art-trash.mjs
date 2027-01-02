// The trash from the chat (plan 2026-11-20 §7, §10): art_trash_list, art_trash_restore (into the
// caller's workdir only, as `art-studio.mjs trash restore`), and art_trash_empty, which empties
// ONLY after the owner's Yes in the Studio chat. Two steps, enforced here: a call without
// confirm_ask_id removes nothing; the server computes the trash summary, posts its OWN chat_ask
// ("Empty the trash: N items, X MB? This cannot be undone." with Yes / No) on the artist message
// the call answers, binds the ask to that summary (trash-confirm.mjs) and answers CONFIRM_REQUIRED
// with the ask_id. A second call with that ask_id empties only when the binding confirms (a page
// Yes, within 10 minutes, once, same trash digest); otherwise it is refused and nothing is removed.
import { emptyTrash, listTrash, restoreTrash, trashSummary } from "../art-delete.mjs";
import { actorFor, actorLabel } from "./art-actor.mjs";
import { hostBindings, YES } from "./trash-confirm.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const homeOf = (deps) => deps?.studio?.repoRoot ?? deps?.home ?? null;
const PURPOSE = "trash-empty";
const TRASH_ID = { type: "string", pattern: "^t-[0-9a-z]+-[0-9a-f]{6}$" };
const REFUSED = {
  NOT_CONFIRMED: "the owner has not answered Yes to that question in the Studio chat",
  CONFIRM_EXPIRED: "that question is more than 10 minutes old: ask again",
  CONFIRM_USED: "that question was already used to empty the trash: ask again",
  TRASH_CHANGED: "the trash changed since the question was asked: ask again",
};

export function sizeText(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} KB`;
  return `${n} B`;
}
export const trashQuestion = ({ count, bytes }) =>
  `Empty the trash: ${count} item${count === 1 ? "" : "s"}, ${sizeText(bytes)}? This cannot be undone.`;

function emptyStep(a, deps, meta) {
  const home = homeOf(deps);
  const chat = deps?.chat;
  if (!home || typeof chat?.ask !== "function" || typeof chat.askAnswer !== "function")
    throw fail(
      409,
      "NO_STUDIO_CHAT",
      "the trash is emptied only after the owner's Yes in the Studio chat: open the Studio",
    );
  const binds = deps.trashConfirm ?? hostBindings;
  const now = (deps.now ?? Date.now)();
  const summary = trashSummary(home);
  const digest = summary.digest;
  if (!a.confirm_ask_id) {
    if (typeof meta?.chatId !== "string")
      throw fail(400, "CHAT_ID_REQUIRED", "pass chat_id: the artist message asking to empty it");
    const question = trashQuestion(summary);
    const options = [YES, "No"];
    const { askId } = chat.ask(meta.linkId, { chatId: meta.chatId, question, options });
    binds.bind(askId, { purpose: PURPOSE, digest, at: now });
    return { ok: false, code: "CONFIRM_REQUIRED", ask_id: askId, question, summary };
  }
  const answer = chat.askAnswer(a.confirm_ask_id)?.answer ?? null;
  const verdict = binds.check(a.confirm_ask_id, { purpose: PURPOSE, digest, now, answer });
  if (verdict !== "ok") throw fail(409, verdict, REFUSED[verdict] ?? verdict);
  const out = emptyTrash(home, { confirm: true, expectDigest: digest });
  return { ok: true, removed: out.removed, bytes: out.bytes };
}

export const ART_TRASH_ACTIONS = [
  {
    name: "art_trash_list",
    kind: "domain",
    scope: "read",
    paid: false,
    destructive: false,
    button: false,
    description:
      "List the art trash: each entry (trashId, what it held, where it came from), the total size and whether it is above the warning size. Nothing ever leaves the trash on its own.",
    schema: {
      type: "object",
      properties: {
        // One entry in full: what a compact page's { id, oversized } stub loads (result-compact.mjs).
        trash_id: TRASH_ID,
      },
      additionalProperties: false,
    },
    handler: (a, deps) => {
      const home = homeOf(deps);
      if (!home) throw fail(409, "NO_PROJECT", "no project root is mounted");
      const { entries, totalBytes, warn, warnBytes } = listTrash(home);
      if (a?.trash_id === undefined) return { entries, totalBytes, warn, warnBytes };
      const entry = entries.find((e) => e.trashId === a.trash_id);
      if (!entry) throw fail(404, "NOT_FOUND", "no such trash entry");
      return { entry };
    },
  },
  {
    name: "art_trash_restore",
    kind: "domain",
    scope: "write",
    target: "checkout",
    paid: false,
    destructive: false,
    button: false,
    description:
      "Restore one trash entry (trash_id from art_trash_list) into your working copy (workdir) only: identical bytes at the original paths, journaled. Refused: WOULD_OVERWRITE (a different file is there now), NOT_RESTORABLE, TRASH_DAMAGED, NOT_FOUND.",
    schema: {
      type: "object",
      properties: { trash_id: TRASH_ID },
      required: ["trash_id"],
      additionalProperties: false,
    },
    handler: (a, deps, meta) => {
      if (!meta?.target?.root) throw fail(400, "WORKDIR_REQUIRED", "pass workdir: your checkout");
      const home = homeOf(deps) ?? meta.target.root;
      const actor = actorLabel(actorFor(meta, { chat: deps.chat, login: deps.login }));
      return { ok: true, ...restoreTrash(home, a.trash_id, meta.target, { actor }) };
    },
  },
  {
    name: "art_trash_empty",
    kind: "domain",
    scope: "write",
    target: "store",
    paid: false,
    destructive: false,
    button: false,
    description:
      "Empty the art trash, only on the owner's Yes in the Studio chat. Call it first with the chat_id of the artist's request and no confirm_ask_id: it posts a Yes/No question showing the item count and size and answers CONFIRM_REQUIRED with ask_id. After the artist answers, call again with confirm_ask_id. Refused (nothing removed): NOT_CONFIRMED, CONFIRM_EXPIRED (over 10 minutes), CONFIRM_USED, TRASH_CHANGED.",
    schema: {
      type: "object",
      properties: { confirm_ask_id: { type: "string", pattern: "^ask_[0-9a-f]{12}$" } },
      additionalProperties: false,
    },
    handler: emptyStep,
  },
];
