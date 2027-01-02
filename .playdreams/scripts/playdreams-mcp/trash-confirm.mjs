// The owner's confirmation an agent's Empty trash needs (plan 2026-11-20 §7, §10). art_trash_empty
// posts the server's OWN chat_ask and binds its id here to the purpose and the trash digest it
// showed. check() confirms only that bound ask, answered "Yes" from the Studio page (the chat
// store's page answer, never a tool call), within CONFIRM_MAX_AGE_MS of the ask, once, while the
// digest still matches; otherwise it names the refusal. A refusal never uses the ask up.
//   bind(askId, { purpose, digest, at })
//   check(askId, { purpose, digest, now, maxAgeMs?, answer: { answer, via } | null })
//     → "ok" | "NOT_CONFIRMED" | "CONFIRM_EXPIRED" | "CONFIRM_USED" | "TRASH_CHANGED"
// Bindings live in the host process: an ask from before a host restart confirms nothing.
export const CONFIRM_MAX_AGE_MS = 600000;
export const YES = "Yes";

export function createConfirmBindings() {
  const asks = new Map();
  return {
    bind(askId, { purpose, digest, at }) {
      asks.set(askId, { purpose, digest, at, used: false });
    },
    check(askId, { purpose, digest, now, maxAgeMs = CONFIRM_MAX_AGE_MS, answer } = {}) {
      const b = asks.get(askId);
      if (!b || b.purpose !== purpose) return "NOT_CONFIRMED";
      if (b.used) return "CONFIRM_USED";
      if (!(now - b.at <= maxAgeMs)) return "CONFIRM_EXPIRED";
      if (answer?.answer !== YES || answer.via !== "page") return "NOT_CONFIRMED";
      if (b.digest !== digest) return "TRASH_CHANGED";
      b.used = true;
      return "ok";
    },
  };
}

/** The host's bindings (one per process); tests pass their own through deps.trashConfirm. */
export const hostBindings = createConfirmBindings();
