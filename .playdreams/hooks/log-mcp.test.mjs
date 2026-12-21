import assert from "node:assert/strict";
import { test } from "node:test";
import {
  eventFromHookInput,
  KNOWLEDGE_TOOLS,
  parseMcpToolName,
  responseOk,
  SEARCH_TOOLS,
  searchSummary,
  textMiss,
  verdictFromHookInput,
} from "./log-mcp.mjs";

// pd-asset-bank search_assets shape: JSON embedded in an MCP text content part.
const abSearchResponse = (results) => ({
  content: [
    { type: "text", text: JSON.stringify({ query: "x", totalMatches: results.length, results }) },
  ],
});

test("parseMcpToolName splits server/tool on the __ separator", () => {
  assert.deepEqual(parseMcpToolName("mcp__pd-asset-bank__search_assets"), {
    server: "pd-asset-bank",
    tool: "search_assets",
  });
  assert.deepEqual(parseMcpToolName("mcp__s__a__b"), { server: "s", tool: "a__b" });
  assert.equal(parseMcpToolName("Read"), null);
});

test("responseOk flags errors and empties", () => {
  assert.deepEqual(responseOk({ isError: true }), { ok: false, empty: false });
  assert.deepEqual(responseOk({ error: "boom" }), { ok: false, empty: false });
  assert.deepEqual(responseOk({ content: [] }), { ok: true, empty: true });
  assert.deepEqual(responseOk({ content: [{ text: "  " }] }), { ok: true, empty: true });
  assert.deepEqual(responseOk({ content: [{ text: "hi" }] }), { ok: true, empty: false });
});

test("verdictFromHookInput emits match:none on empty result", () => {
  const v = verdictFromHookInput({
    tool_name: "mcp__pd-godot-engineering__get_system_recipe",
    tool_response: { content: [] },
  });
  assert.deepEqual(v, {
    server: "pd-godot-engineering",
    tool: "get_system_recipe",
    class: "game",
    match: "none",
    session: "",
    roleRev: "none",
  });
});

test("verdictFromHookInput emits match:none on errored result", () => {
  const v = verdictFromHookInput({
    tool_name: "mcp__pd-asset-bank__search_assets",
    tool_response: { isError: true },
  });
  assert.deepEqual(v, {
    server: "pd-asset-bank",
    tool: "search_assets",
    class: "game",
    match: "none",
    session: "",
    roleRev: "none",
  });
});

test("verdictFromHookInput stays silent on a non-empty ok result (agent's judgment)", () => {
  const v = verdictFromHookInput({
    tool_name: "mcp__pd-asset-bank__search_assets",
    tool_response: { content: [{ text: "a pack" }] },
  });
  assert.equal(v, null);
});

test("verdictFromHookInput returns null for a non-MCP tool", () => {
  assert.equal(verdictFromHookInput({ tool_name: "Read", tool_response: {} }), null);
});

test("call log still records ok/empty alongside the verdict path", () => {
  assert.deepEqual(eventFromHookInput({ tool_name: "mcp__s__t", tool_response: { content: [] } }), {
    server: "s",
    tool: "t",
    class: "game",
    ok: true,
    session: "",
    roleRev: "none",
    empty: true,
  });
  assert.deepEqual(
    eventFromHookInput({ tool_name: "mcp__s__t", tool_response: { content: [{ text: "x" }] } }),
    { server: "s", tool: "t", class: "game", ok: true, session: "", roleRev: "none" },
  );
});

test("plan 1.5: a claude-in-chrome call is tooling; an is_error response records ok:false", () => {
  const chrome = eventFromHookInput({
    tool_name: "mcp__claude-in-chrome__navigate",
    tool_response: { content: [{ text: "ok" }] },
  });
  assert.equal(chrome.class, "tooling");
  for (const name of [
    "mcp__Claude_Browser__click",
    "mcp__remote-devices__Claude_Browser__click",
    "mcp__ccd_session__x",
    "mcp__plugin_figma_figma__get_code",
  ])
    assert.equal(eventFromHookInput({ tool_name: name, tool_response: {} }).class, "tooling", name);
  const errored = eventFromHookInput({
    tool_name: "mcp__pd-asset-bank__search_assets",
    tool_response: { is_error: true, content: [{ text: "boom" }] },
  });
  assert.equal(errored.ok, false);
  assert.equal(errored.class, "game");
  assert.deepEqual(responseOk([{ type: "text", text: "" }]), { ok: true, empty: true });
});

test("SEARCH_TOOLS covers pd-asset-bank + godot recipe search tools", () => {
  for (const t of [
    "search_assets",
    "browse_packs",
    "search_recipes",
    "get_system_recipe",
    "search_addons",
  ])
    assert.ok(SEARCH_TOOLS.has(t), `missing ${t}`);
});

test("searchSummary extracts query + resultCount + hit + matched from an pd-asset-bank search", () => {
  const s = searchSummary(
    { query: "cozy wood tiles", limit: 3 },
    abSearchResponse([
      { asset: { slug: "cozy/tile_a", filename: "tile_a.png" }, pack: { slug: "cozy" } },
      { asset: { slug: "cozy/tile_b" }, pack: { slug: "cozy" } },
    ]),
  );
  assert.equal(s.query, "cozy wood tiles");
  assert.equal(s.resultCount, 2);
  assert.equal(s.hit, true);
  assert.deepEqual(s.matched, ["cozy/tile_a", "cozy/tile_b"]);
});

test("searchSummary records a no-result search (empty results array) as hit:false", () => {
  const s = searchSummary({ query: "neon dragon boss" }, abSearchResponse([]));
  assert.equal(s.query, "neon dragon boss");
  assert.equal(s.resultCount, 0);
  assert.equal(s.hit, false);
  assert.ok(!("matched" in s)); // no matched array when empty
});

test("searchSummary handles a godot single-recipe response (get_system_recipe)", () => {
  const s = searchSummary(
    { system: "grid_board_interaction" },
    {
      content: [
        {
          type: "text",
          text: JSON.stringify({ id: "grid-board-interaction-match3", name: "Grid Board" }),
        },
      ],
    },
  );
  assert.equal(s.query, "grid_board_interaction"); // read from the `system` input key
  assert.equal(s.resultCount, 1);
  assert.equal(s.hit, true);
  assert.deepEqual(s.matched, ["grid-board-interaction-match3"]);
});

test("searchSummary handles a {results:[...]} envelope (search_recipes / search_addons)", () => {
  const s = searchSummary(
    { query: "match 3" },
    {
      content: [
        {
          type: "text",
          text: JSON.stringify({ results: [{ id: "r1" }, { id: "r2" }, { id: "r3" }], total: 3 }),
        },
      ],
    },
  );
  assert.equal(s.resultCount, 3);
  assert.equal(s.hit, true);
  assert.deepEqual(s.matched, ["r1", "r2", "r3"]);
});

test("searchSummary is defensive — unparseable response keeps query, omits result fields", () => {
  const s = searchSummary(
    { query: "player sprite" },
    { isError: true, content: [{ type: "text", text: "MCP error -32603: Failed query" }] },
  );
  assert.equal(s.query, "player sprite");
  assert.ok(!("resultCount" in s));
  assert.ok(!("hit" in s));
});

test("eventFromHookInput merges search fields for a search tool, leaves others untouched", () => {
  const searchEvent = eventFromHookInput({
    tool_name: "mcp__pd-asset-bank__search_assets",
    tool_input: { query: "wooden tiles" },
    tool_response: abSearchResponse([{ asset: { slug: "a" }, pack: { slug: "p" } }]),
  });
  assert.equal(searchEvent.server, "pd-asset-bank");
  assert.equal(searchEvent.tool, "search_assets");
  assert.equal(searchEvent.query, "wooden tiles");
  assert.equal(searchEvent.resultCount, 1);
  assert.equal(searchEvent.hit, true);
  // a non-search tool never carries query/result fields
  const nonSearch = eventFromHookInput({
    tool_name: "mcp__pd-asset-bank__import_assets",
    tool_input: { query: "should be ignored" },
    tool_response: { content: [{ text: "ok" }] },
  });
  assert.ok(!("query" in nonSearch));
  assert.ok(!("resultCount" in nonSearch));
});

// ── knowledge-returning MCP tools (recipe / blueprint / guide resolution) ────
test("KNOWLEDGE_TOOLS enumerates every knowledge-returning tool in mcp-quick-reference", () => {
  for (const t of [
    "get_system_recipe",
    "search_recipes",
    "get_implementation_blueprint",
    "get_technical_design",
    "get_feature_template",
    "get_game_design_guide",
    "get_genre_details",
    "get_camera_guide",
    "search_genres",
    "get_taxonomy",
    "get_addon_details",
  ])
    assert.ok(KNOWLEDGE_TOOLS.has(t), `missing ${t}`);
});

test("a knowledge tool records WHAT was asked for, not just that it was asked", () => {
  const e = eventFromHookInput({
    tool_name: "mcp__pd-godot-engineering__get_implementation_blueprint",
    tool_input: { genreId: "casual/puzzle/match-3" },
    tool_response: { content: [{ type: "text", text: JSON.stringify({ id: "match-3-bp" }) }] },
  });
  assert.equal(e.query, "casual/puzzle/match-3");
  assert.equal(e.hit, true);
});

test("textMiss reads a PROSE miss — the case JSON parsing cannot see", () => {
  assert.equal(textMiss("No recipes found for: tilemap"), true);
  assert.equal(textMiss("No metagame technical design available for 'match-3'."), true);
  assert.equal(textMiss("Addon not found: phantom-camera"), true);
  // Real knowledge content that merely CONTAINS the words must not read as a miss.
  assert.equal(textMiss("# Match-3 recipe\n\nIf no match is found, reshuffle the board."), false);
  assert.equal(textMiss(""), false);
  assert.equal(textMiss(null), false);
});

test("a prose miss from a knowledge tool records hit:false AND emits a `none` verdict", () => {
  const hook = {
    tool_name: "mcp__pd-godot-engineering__search_recipes",
    tool_input: { query: "tilemap autotile" },
    tool_response: {
      content: [{ type: "text", text: "No recipes found for: tilemap autotile" }],
    },
  };
  const e = eventFromHookInput(hook);
  assert.equal(e.hit, false);
  assert.equal(e.query, "tilemap autotile");
  assert.deepEqual(verdictFromHookInput(hook), {
    server: "pd-godot-engineering",
    tool: "search_recipes",
    class: "game",
    match: "none",
    session: "",
    roleRev: "none",
  });
});

test("a knowledge tool that RETURNS content emits no verdict — direct/partial is a judgment call", () => {
  assert.equal(
    verdictFromHookInput({
      tool_name: "mcp__pd-godot-engineering__get_system_recipe",
      tool_input: { system: "save_load" },
      tool_response: { content: [{ type: "text", text: JSON.stringify({ id: "save_load" }) }] },
    }),
    null,
  );
});

test("a unified playdreams name logs the legacy server and base tool, via playdreams", () => {
  assert.deepEqual(parseMcpToolName("mcp__playdreams__assets_search_assets"), {
    server: "pd-asset-bank",
    tool: "search_assets",
    via: "playdreams",
  });
  const e = eventFromHookInput({
    tool_name: "mcp__playdreams__assets_search_assets",
    tool_input: { query: "forest tiles" },
    tool_response: abSearchResponse([{ id: "a1" }]),
    session_id: "s1",
  });
  assert.equal(e.server, "pd-asset-bank");
  assert.equal(e.tool, "search_assets");
  assert.equal(e.via, "playdreams");
  assert.equal(e.query, "forest tiles");
  assert.equal(e.resultCount, 1);
});

test("unified knowledge tools match on the base tool; local groups map to server playdreams", () => {
  const g = eventFromHookInput({
    tool_name: "mcp__playdreams__godot_get_system_recipe",
    tool_input: { system: "inventory" },
    tool_response: { content: [{ type: "text", text: "No recipe found for: inventory" }] },
  });
  assert.equal(g.server, "pd-godot-engineering");
  assert.equal(g.query, "inventory");
  assert.equal(g.hit, false);
  const v = verdictFromHookInput({
    tool_name: "mcp__playdreams__gdk_search_genres",
    tool_response: { content: [] },
  });
  assert.equal(v.server, "pd-game-design-knowledge");
  assert.equal(v.via, "playdreams");
  assert.deepEqual(parseMcpToolName("mcp__playdreams__chat_read"), {
    server: "playdreams",
    tool: "chat_read",
    via: "playdreams",
  });
  assert.equal(parseMcpToolName("mcp__pd-asset-bank__search_assets").via, undefined);
});

// Phase 2.1: a call made inside a persona subagent carries that persona's role revision (the
// marker hash in its projected agent); the main session and unversioned agents read "none".
test("the mcp row carries the calling agent's role revision", () => {
  const civi = eventFromHookInput({ tool_name: "mcp__s__t", agent_type: "civi" });
  assert.match(civi.roleRev, /^[0-9a-f]{12}$/);
  const gp = eventFromHookInput({ tool_name: "mcp__s__t", agent_type: "general-purpose" });
  assert.equal(gp.roleRev, "none");
  const v = verdictFromHookInput({
    tool_name: "mcp__s__t",
    agent_type: "jen",
    tool_response: { content: [] },
  });
  assert.match(v.roleRev, /^[0-9a-f]{12}$/);
});
