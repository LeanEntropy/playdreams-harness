// Fit what a child agent receives at its start into one hook text. Claude Code takes at most 10,000
// characters for one `additionalContext`; anything longer goes to a file and the child sees only a
// preview (code.claude.com/docs/en/hooks). So nothing longer is ever sent, and what is left out is
// said, with the command that prints it.
//
// ORDER: instructions first (feature contract, brief, model directive, as the gates queued them),
// memory last. WHAT GIVES WAY, in this order: 1. memory (the owner's standing rules stay while they
// fit); 2. the feature contract; 3. the lifecycle notes after it; 4. a brief the project made longer
// than the limit by itself. The shipped brief always arrives whole.
// memory-replay-start.mjs gathers the parts.
import { projectAgentMemory } from "../memory-replay.mjs";
import { BLOCK_CLOSE, BLOCK_OPEN } from "./feature-contract-core.mjs";
import { BRIEF_KINDS, briefClose, briefOpen } from "./implementer-brief.mjs";
import { constraintsSection } from "./owner-constraints.mjs";

export const DELIVERY_LIMIT = 10_000;
export const CONTRACT_COMMAND =
  "- `FEATURE: <ID>` (each one, except `none`): run `node .playdreams/scripts/feature-contract.mjs render <ID>` with the ID from your own prompt.";
const TOO_LONG = "the start text of an agent is limited in length";
const CONTRACT_NOTE = `[harness] The feature contract was left out: ${TOO_LONG}. It is binding. Fetch it before you start, going by the lines in YOUR prompt:\n${CONTRACT_COMMAND}`;
const NOTES_NOTE = `[harness] The feature lifecycle notes were left out: ${TOO_LONG}.`;
const memoryNote = (agent) =>
  `[harness] This agent's memory was left out: ${TOO_LONG}. To read it, run \`node .playdreams/scripts/memory-replay.mjs --agent ${agent}\`.`;
const briefNote = (kind) =>
  `[harness] The ${kind} brief was left out: ${TOO_LONG}. Fetch it before you start: run \`node .playdreams/scripts/implementer-brief.mjs --kind ${kind}\`.`;

const join = (...parts) => parts.filter(Boolean).join("\n\n");

// The contract block opens the queued text (feature-contract-gate runs first); its closing sentinel
// is the LAST one, so an owner's quote that contains the sentinel cannot cut the block short.
function withoutContract(text) {
  const a = text.indexOf(BLOCK_OPEN);
  const b = text.lastIndexOf(BLOCK_CLOSE);
  if (a < 0 || b < a) return text;
  return text.slice(0, a) + CONTRACT_NOTE + text.slice(b + BLOCK_CLOSE.length);
}

// The gate's notes are the lines directly after the contract, up to the next queued part.
function withoutNotes(text) {
  const at = text.indexOf(CONTRACT_NOTE);
  if (at < 0) return text;
  const from = at + CONTRACT_NOTE.length;
  const next = text.indexOf("\n\n", from);
  const end = next < 0 ? text.length : next;
  return end > from ? `${text.slice(0, from)}\n${NOTES_NOTE}${text.slice(end)}` : text;
}

function withoutBrief(text) {
  for (const kind of BRIEF_KINDS) {
    const a = text.indexOf(briefOpen(kind));
    const b = text.lastIndexOf(briefClose(kind));
    if (a >= 0 && b > a)
      return text.slice(0, a) + briefNote(kind) + text.slice(b + briefClose(kind).length);
  }
  return text;
}

/** A memory block that holds only the owner's standing rules for `agent`; "" when there are none. */
export function rulesBlock(root, agent) {
  const constraints = constraintsSection(root, agent).text;
  return constraints ? projectAgentMemory({ agent, constraints }).block : "";
}

/**
 * -> { text, memoryDelivered }. `instructions` is the queued text ("" when none), `memory` the replay
 * block of `agent` ("" when none), `rules` a block of only the owner's standing rules.
 */
export function fitDelivery({ instructions = "", memory = "", rules = "", agent = "" }) {
  const whole = join(instructions, memory);
  if (whole.length <= DELIVERY_LIMIT) return { text: whole, memoryDelivered: !!memory };
  const said = memory ? memoryNote(agent) : "";
  let body = instructions;
  for (const shorten of [null, withoutContract, withoutNotes, withoutBrief]) {
    if (shorten) body = shorten(body);
    for (const text of [join(body, rules, said), join(body, said)])
      if (text.length <= DELIVERY_LIMIT) return { text, memoryDelivered: false };
  }
  return { text: join(body, said), memoryDelivered: false };
}
