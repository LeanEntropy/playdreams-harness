// UserPromptSubmit hook. An agent in Codex could answer as the person, so typed words approve nothing:
// a prompt that reads like an approval is answered with the place where the person decides. A budget
// code is blocked, so the agent never sees it. Every other prompt goes as hashes, never as text, into
// the list a memory quote is checked against (scripts/lib/owner-prompts.mjs), and gets the memory
// entries that fit it while a persona is adopted (scripts/lib/memory-adopted.mjs). Never fails a prompt.
import nodeFs from "node:fs";
import { budgetCommand, codeReply } from "../scripts/budget-command.mjs";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { mainCheckoutRootFs } from "../scripts/lib/env-worktree.mjs";
import { onPrompt } from "../scripts/lib/memory-adopted.mjs";
import { MEMORY_PROMPTS_REL, recordPrompt } from "../scripts/lib/owner-prompts.mjs";

const NOT_HERE = "Nothing was approved: on Codex, typing in the chat approves nothing.";

/** The stdout text for this payload, "" for an ordinary prompt. */
export function codexAnswer(payload) {
  const prompt = String(payload?.prompt ?? "");
  const budget = `${NOT_HERE} Decide the budget request on the Settings page of the Studio, or in your own terminal: node .playdreams/scripts/budget.mjs apply --request <id>`;
  if (codeReply(prompt)) return JSON.stringify({ decision: "block", reason: budget });
  let message = "";
  if (budgetCommand(prompt)) message = budget;
  else if (/^\s*approve spend spa_/i.test(prompt))
    message = `${NOT_HERE} Approve the picture on its card in the Studio, or run the art-gen command yourself in your own terminal with --approve-usd <amount>`;
  else if (/^\s*approve release rel_/i.test(prompt))
    message = `${NOT_HERE} Approve an upload in your own terminal: node .playdreams/scripts/store-deploy.mjs approve --manifest <id>`;
  if (!message) return "";
  return JSON.stringify({
    systemMessage: message,
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: message },
  });
}

/** The stdout text for an ordinary prompt: the memory it brings, or "". */
export async function memoryAnswer(payload, { env = process.env } = {}) {
  const root = env.HARNESS_PROJECT_DIR || payload?.cwd || process.cwd();
  const main = mainCheckoutRootFs(root, nodeFs, () => {}) ?? root;
  recordPrompt(main, payload, { rel: MEMORY_PROMPTS_REL });
  const additionalContext = await onPrompt(payload, { root });
  if (!additionalContext) return "";
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext },
  });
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
      out = codexAnswer(payload) || (await memoryAnswer(payload));
    } catch {
      /* never block a prompt */
    }
    if (out) process.stdout.write(`${out}\n`, () => process.exit(0));
    else process.exit(0);
  });
}
