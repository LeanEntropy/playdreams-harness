#!/usr/bin/env node
// The Art Studio listener, from the terminal (lib/studio-listener.mjs holds the rules).
//   node .playdreams/scripts/studio-listener.mjs status [--json]   alive/stale/none, last seen, id
//   node .playdreams/scripts/studio-listener.mjs spawn             the exact Agent call to start the
//                                                                  background Jen listener, or why not
// Exit 0 always (a status, never a gate); the spawn gate is hooks/studio-listener-gate.mjs.
import "./lib/script-run.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { STUDIO_PRELOAD_QUERY, STUDIO_PRELOAD_TOOLS } from "./lib/studio-inbox-context.mjs";
import { LISTENER_MARKER, listenerStatus } from "./lib/studio-listener.mjs";
// Namespace import: model-router.mjs is project-owned (a seed), so an older copy lacking an export
// must not break this shipped module (ship-boundary MIXED-VERSION rule).
import * as router from "./model-router.mjs";
import { projectRoot } from "./playdreams-mcp/config.mjs";
import { EXIT } from "./verdict.mjs";

export const LISTENER_TASK = "art-direction";
export const LISTENER_DESCRIPTION = "Jen studio listener";

/** The listener dispatch prompt: the marker line, the router's concise directive, the mode. */
export function listenerPrompt(model) {
  const { conciseDirective, currentModelFor } = router;
  const concise =
    typeof conciseDirective === "function"
      ? conciseDirective((currentModelFor?.(model) ?? null) || model)
      : null;
  return [
    LISTENER_MARKER,
    ...(concise ? [concise] : []),
    "You are the Art Studio's dedicated listener, running in the background. The loop:",
    `1. Load the studio tools in ONE call: ToolSearch {query: "${STUDIO_PRELOAD_QUERY}", max_results: ${STUDIO_PRELOAD_TOOLS.length}}.`,
    '2. Call chat_read {listener: "jen"} once, then chat_read {listener: <the listener_id it returned>}',
    "   every time after. Each call long-polls about 5 minutes; an empty answer means call again.",
    "3. Answer each artist message as Jen with chat_reply / chat_ask (its chat_id) and the studio_* /",
    "   art_* tools. Spend rules are unchanged: quote first; above the line the human approves (the",
    "   studio card or the terminal). Never approve your own spend or raise a limit.",
    "4. Outside art (code, game design, git, gates, keys)? chat_reply that the owner should ask in",
    "   the terminal, and keep listening.",
    "5. The moment a chat_read answers stop: true, stop. Return one line: its reason.",
  ].join("\n");
}

/** The Agent tool input that starts the listener (run it from the main session). */
export function spawnCall() {
  const r = router.modelFor(LISTENER_TASK);
  const model = typeof r === "string" ? r : r.model;
  return {
    subagent_type: "jen",
    description: LISTENER_DESCRIPTION,
    run_in_background: true,
    model,
    prompt: listenerPrompt(model),
  };
}

export function run(argv, { root = projectRoot(), out = process.stdout } = {}) {
  const [cmd = "status", ...rest] = argv;
  const s = listenerStatus(root);
  if (cmd === "status") {
    out.write(rest.includes("--json") ? `${JSON.stringify(s)}\n` : `${s.line}\n`);
    return 0;
  }
  if (cmd === "spawn") {
    if (!s.spawn) out.write(`${JSON.stringify({ spawn: false, reason: s.line })}\n`);
    else out.write(`${JSON.stringify({ spawn: true, agent: spawnCall() }, null, 2)}\n`);
    return 0;
  }
  out.write("usage: studio-listener.mjs status [--json] | spawn\n");
  return 1;
}

if (isEntrypoint(import.meta.url))
  process.exitCode = run(process.argv.slice(2)) === 0 ? EXIT.pass : EXIT.fail;
