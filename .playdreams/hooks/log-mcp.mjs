// PostToolUse(mcp__*) hook: append one `kind:"mcp"` telemetry event for EVERY MCP
// tool call — the deterministic, zero-model-token capture of MCP utilization (which
// server, which tool, did it return usefully). This closes the harness's single
// biggest blind spot: MCP usage was previously only ever narrative, never persisted.
// `mcp` is a MANDATORY telemetry kind, so it is logged even with collection toggled
// off. Contract: NEVER blocks or fails the session — exit 0 always.

import { isEntrypoint } from "../scripts/entrypoint.mjs";
import {
  KNOWLEDGE_TOOLS,
  SEARCH_TOOLS,
  SUMMARIZED_TOOLS,
  searchSummary,
  textMiss,
} from "../scripts/lib/mcp-search-summary.mjs";
import { parseToolId } from "../scripts/lib/pd-tool-names.mjs";
import { roleRevOf } from "../scripts/lib/row-stamp.mjs";
import { mcpClass } from "../scripts/mcp-classes.mjs";

// `mcp__<server>__<tool>` → { server, tool }; a unified `mcp__playdreams__<group>_<tool>` logs its
// legacy pd- server and base tool plus `via: "playdreams"`, so every report keeps reading `server`.
export const parseMcpToolName = parseToolId;

// Search/knowledge capture lives in scripts/lib/mcp-search-summary.mjs; re-exported here unchanged.
export { KNOWLEDGE_TOOLS, SEARCH_TOOLS, searchSummary, textMiss };

// Best-effort success read of the MCP result envelope: the response's `is_error` (the hook
// payload's spelling; `isError` is the MCP wire spelling) or an `error` => not ok; an empty content
// payload => ok but flagged `empty` (a "no useful match"). A bare content array is read as content.
export function responseOk(resp) {
  if (resp == null) return { ok: true, empty: true };
  if (resp.is_error === true || resp.isError === true || resp.error != null)
    return { ok: false, empty: false };
  const content = Array.isArray(resp) ? resp : resp.content;
  if (Array.isArray(content)) {
    const empty =
      content.length === 0 ||
      content.every((c) => (c?.text ?? "").trim() === "" && !c?.data && !c?.resource);
    return { ok: true, empty };
  }
  return { ok: true, empty: false };
}

export function eventFromHookInput(hook) {
  const parsed = parseMcpToolName(hook?.tool_name);
  if (!parsed) return null;
  const { ok, empty } = responseOk(hook?.tool_response);
  // `session` is what makes a repeated miss countable ACROSS sessions: one bad query is a bad
  // query, the same unanswered question in two sessions is a gap (skill-gap-detect.mjs). Without
  // it an mcp row is unattributable and the ≥2-session threshold cannot be evaluated at all.
  // `class` (game|tooling, scripts/mcp-classes.mjs) lets reports default to game work without
  // dropping the operator's browser/connector traffic.
  const data = {
    server: parsed.server,
    tool: parsed.tool,
    class: mcpClass(parsed.server, parsed.tool),
    ok,
    session: hook?.session_id ?? "",
    // The role revision of the agent that made the call (Phase 2.1): a subagent's payload carries
    // agent_type, the main session's does not ("none"). appendEvent stamps harnessVersion.
    roleRev: roleRevOf(hook?.agent_type),
  };
  if (parsed.via) data.via = parsed.via;
  if (empty) data.empty = true;
  // Search- and knowledge-type tools additionally carry the query + a small result summary.
  if (SUMMARIZED_TOOLS.has(parsed.tool)) {
    Object.assign(data, searchSummary(hook?.tool_input, hook?.tool_response));
    // A prose miss is still a miss, and nothing above can see it.
    if (data.hit === undefined && textMiss(hook?.tool_response)) {
      data.hit = false;
      data.resultCount = 0;
    }
  }
  return data;
}

// An empty or errored MCP result IS a "no useful match" — knowable without judgment — so
// auto-emit an mcp verdict (match:"none") for it. A non-empty, ok result leaves the verdict
// to the agent (direct/partial require a judgment call). Reuses the SAME empty/ok logic as
// the call log above.
export function verdictFromHookInput(hook) {
  const parsed = parseMcpToolName(hook?.tool_name);
  if (!parsed) return null;
  const { ok, empty } = responseOk(hook?.tool_response);
  const prose = SUMMARIZED_TOOLS.has(parsed.tool) && textMiss(hook?.tool_response);
  if (ok && !empty && !prose) return null;
  return {
    server: parsed.server,
    tool: parsed.tool,
    class: mcpClass(parsed.server, parsed.tool),
    match: "none",
    session: hook?.session_id ?? "",
    roleRev: roleRevOf(hook?.agent_type),
    ...(parsed.via ? { via: parsed.via } : {}),
  };
}

if (isEntrypoint(import.meta.url)) {
  try {
    const { readStdinJson } = await import("./hook-io.mjs");
    const hook = await readStdinJson();
    const data = eventFromHookInput(hook);
    if (data) {
      const { appendEvent } = await import("../scripts/telemetry.mjs");
      appendEvent("mcp", data);
      const verdict = verdictFromHookInput(hook);
      if (verdict) appendEvent("mcp", verdict);
    }
  } catch {
    /* never block the session */
  }
  process.exit(0);
}
