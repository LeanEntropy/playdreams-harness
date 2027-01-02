// PROJECT MEMORY for studio chat. The artist's requests come through chat_read, not as prompts, so the read carries what the prompt hook would have given:
//   - `memory`: Jen's entries that fit these messages and did not come with the previous read
//   - each artist message is recorded as an owner's words (hashes only, lib/owner-prompts.mjs), so she
//     can store a correction with `--quote`. A peer note never is.
// Best effort: a failure leaves the read as it was.
import nodeFs from "node:fs";
import { mainCheckoutRootFs } from "../lib/env-worktree.mjs";
import { moreFor } from "../lib/memory-adopted.mjs";
import { MEMORY_PROMPTS_REL, recordPrompt } from "../lib/owner-prompts.mjs";

/** createChatMemory(root) → async (chat_read result) → the result, with `memory` when any fits. */
export function createChatMemory(root) {
  let previous = [];
  return async (result) => {
    const texts = (result?.messages ?? []).map((m) => m.text).filter((t) => typeof t === "string");
    if (!root || !texts.length) return result;
    try {
      const main = mainCheckoutRootFs(root, nodeFs, () => {}) ?? root;
      for (const prompt of texts) recordPrompt(main, { prompt }, { rel: MEMORY_PROMPTS_REL });
      const { taskOf } = await import("../lib/memory-select.mjs");
      const task = taskOf({ prompt: texts.join("\n") });
      const { text, ids } = await moreFor(root, "jen", task, previous);
      if (ids.length) previous = ids;
      return text ? { ...result, memory: text } : result;
    } catch {
      return result;
    }
  };
}
