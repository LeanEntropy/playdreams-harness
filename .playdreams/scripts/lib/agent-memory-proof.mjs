// WHAT COUNTS AS PROOF for a memory entry (lib/agent-memory.mjs). An agent's own opinion does not.
//   owner     the quote is words the owner typed (lib/owner-prompts.mjs, the memory's own list)
//   gate:     the gate was approved
//   feature:  the feature is done, or a review finding on it was fixed
//   verify:   its smoke, tests or capture failed before and passes now
// The last three come from lib/lesson-proof.mjs. A `lesson:` line's are bound to its own session.
import nodeFs from "node:fs";
import { mainCheckoutRootFs } from "./env-worktree.mjs";
import { readScopeState } from "./game-dir-config.mjs";
import { isProven, resolveBoundProof, resolveProof } from "./lesson-proof.mjs";
import { MEMORY_PROMPTS_REL, matchPrompt } from "./owner-prompts.mjs";

export const PROOF_HELP =
  'proof is --quote "<the owner\'s own words, one full sentence or line>", or --proof gate:<gate> | feature:<id> | verify:<id>';

/** The proof object for a CLI add, or a throw that says what is missing. */
export function requireProof(root, { quote, ref }) {
  if (quote) {
    const home = mainCheckoutRootFs(root, nodeFs, () => {}) ?? root;
    const hit = matchPrompt(home, quote, MEMORY_PROMPTS_REL);
    if (hit)
      return { type: "owner", ref: `"${quote.trim().slice(0, 200)}" (${hit.at.slice(0, 10)})` };
    throw new Error(
      `not stored: the owner typed no sentence or line "${quote}". Quote a full one, word for word`,
    );
  }
  const type = ref ? resolveProof(root, ref) : "unproven";
  if (isProven(type)) return { type, ref };
  throw new Error(`not stored, no proof${ref ? ` in ${ref}` : ""}: ${PROOF_HELP}`);
}

/** For a `lesson:` line: `{ proof }`, `{ proof, waiting: true }` (its work is still open) or null. */
export function lineProof(root, ref, { session, fsLike = nodeFs }) {
  if (!ref) return null;
  const type = resolveBoundProof(root, ref, { session, fsLike });
  if (isProven(type)) return { proof: { type, ref } };
  const [kind, id] = [ref.slice(0, ref.indexOf(":")), ref.slice(ref.indexOf(":") + 1)];
  const state = readScopeState(root, fsLike.readFileSync);
  const open =
    kind === "gate"
      ? state?.gates?.[id]?.status === "pending"
      : state?.feature?.id === id && state.feature.status !== "done";
  return open ? { proof: { type: "waiting", ref }, waiting: true } : null;
}

/** settleWaiting's check: the proof a waiting entry named, once it is there. */
export const laterProof =
  (root, fsLike = nodeFs) =>
  (e) => {
    const type = resolveProof(root, e.proof?.ref, { fsLike });
    return isProven(type) ? { type, ref: e.proof.ref } : null;
  };
