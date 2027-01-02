// What a subagent is told when its dispatch could not be told apart from others that started with it
// (hooks/memory-replay-start.mjs claimOldest).
import { CONTRACT_COMMAND } from "./subagent-delivery.mjs";

const MEMORY_LINE =
  '- `ROLE: impl` or `ROLE: architect`: for this project\'s engineering memory run `node .playdreams/scripts/memory-replay.mjs --agent engineering --task "<your task in a few words>"`.';

// The child knows its own prompt; the hook does not. So the note names the markers to look for there.
export const AMBIGUOUS_NOTE = [
  "[harness] Several agents of this type started together with different instructions queued (a brief or a feature contract). The harness could not tell which were yours, so it delivered none. Fetch your own now, going only by the lines in YOUR prompt:",
  "- `BRIEF: reviewer`: run `node .playdreams/scripts/implementer-brief.mjs --kind reviewer`.",
  "- `ROLE: impl`, with no `BRIEF: reviewer`, `BRIEF: none` or `AUTHORED-BY:` line: run `node .playdreams/scripts/implementer-brief.mjs`.",
  CONTRACT_COMMAND,
  MEMORY_LINE,
  "Follow what they print. If your prompt has none of these lines, continue: no brief or contract is missing.",
].join("\n");

// The pd- workers hold their brief already: they fetch only the contract.
export const WORKER_NOTE = AMBIGUOUS_NOTE.replace(/^.*implementer-brief\.mjs.*\n/gm, "");
