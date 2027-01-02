// Fit what a child agent receives at its start into one hook text. Codex takes at most 10,000
// characters for one `additionalContext`; anything longer goes to a file and the child sees only a
// preview. So nothing longer is ever sent, and what is left out is
// said, with the command that prints it.
//
// ORDER: instructions first (feature contract, brief, model directive, as the gates queued them),
// memory last, built for the room that is left (lib/memory-block.mjs names what it left out).
// WHAT GIVES WAY when even a small block has no room: 1. memory (the owner's standing rules stay while
// they fit); 2. the feature contract; 3. the lifecycle notes after it; 4. a brief the project made
// longer than the limit by itself. The shipped brief always arrives whole.
// memory-replay-start.mjs gathers the parts.
import { BLOCK_CLOSE, BLOCK_OPEN } from "./feature-contract-core.mjs";
import { BRIEF_KINDS, briefClose, briefOpen } from "./implementer-brief.mjs";

// A copy of memory-replay-start.mjs that a project edited still imports it from here.
export { rulesBlock } from "./memory-choose.mjs";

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

/** Below this much room beside the standing rules, a memory block would hold nothing useful. */
const MEMORY_MIN = 900;

/**
 * -> { text, memory }. `instructions` is the queued text ("" when none), `memoryFor(space)` builds the
 * memory block of `agent` for that much room (null when it gets none), `rules` is a block of only the
 * owner's standing rules. `memory` comes back when it was delivered. A `memoryFor` that fails costs
 * the memory, never the instructions.
 *
 * An older hook passes its finished block as the text `memory` and reads `memoryDelivered`.
 */
export function fitDelivery({ memory: block, ...parts }) {
  const d = fit(block ? { ...parts, memoryFor: () => ({ block }) } : parts);
  return { ...d, memoryDelivered: !!d.memory };
}

function built(memoryFor, space) {
  try {
    return memoryFor(space);
  } catch {
    return null;
  }
}

function fit({ instructions = "", memoryFor = null, rules = "", agent = "" }) {
  const space = DELIVERY_LIMIT - (instructions ? instructions.length + 2 : 0);
  if (!memoryFor) {
    if (space >= 0) return { text: instructions, memory: null };
  } else if (space >= rules.length + MEMORY_MIN || !instructions) {
    const memory = built(memoryFor, space);
    const text = join(instructions, memory?.block ?? rules);
    if (text.length <= DELIVERY_LIMIT) return { text, memory };
  }
  const said = memoryFor ? memoryNote(agent) : "";
  let body = instructions;
  for (const shorten of [null, withoutContract, withoutNotes, withoutBrief]) {
    if (shorten) body = shorten(body);
    for (const text of [join(body, rules, said), join(body, said)])
      if (text.length <= DELIVERY_LIMIT) return { text, memory: null };
  }
  return { text: join(body, said), memory: null };
}
