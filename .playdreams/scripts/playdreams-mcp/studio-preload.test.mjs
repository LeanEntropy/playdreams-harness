import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { wakeLine } from "../../hooks/studio-rewake.mjs";
import {
  STUDIO_PRELOAD_HINT,
  STUDIO_PRELOAD_QUERY,
  STUDIO_PRELOAD_TOOLS,
} from "../lib/studio-inbox-context.mjs";
import { ACTIONS } from "./action-registry.mjs";
import { chatTools } from "./chat-tools.mjs";
import { INSTRUCTIONS } from "./jsonrpc-stdio.mjs";
import { STUDIO_CORE_ACTIONS } from "./studio-tools.mjs";

const HARNESS = join(import.meta.dirname, "..", "..", "..");
const CALL = `ToolSearch {query: "${STUDIO_PRELOAD_QUERY}", max_results: ${STUDIO_PRELOAD_TOOLS.length}}`;

test("the preload names every chat and studio tool a chat turn uses, and only real tools", () => {
  const names = [...ACTIONS, ...chatTools({ runtime: {} })].map((t) => t.name);
  for (const n of STUDIO_PRELOAD_TOOLS) assert.ok(names.includes(n), `${n} is not a registry tool`);
  const expected = names.filter(
    (n) => /^(chat|studio)_/.test(n) && n !== "studio_open", // studio_open is loaded by its own call
  );
  for (const n of [...expected, "art_list", "art_show"])
    assert.ok(STUDIO_PRELOAD_TOOLS.includes(n), `${n} missing from STUDIO_PRELOAD_TOOLS`);
  assert.equal(
    STUDIO_PRELOAD_QUERY,
    `select:${STUDIO_PRELOAD_TOOLS.map((n) => `mcp__playdreams__${n}`).join(",")}`,
  );
});

test("every place a studio turn starts names the same one call", async () => {
  assert.ok(STUDIO_PRELOAD_HINT.endsWith(CALL));
  assert.ok(INSTRUCTIONS.includes(CALL), "server instructions");
  assert.ok(wakeLine("S1").includes(STUDIO_PRELOAD_HINT), "rewake message");
  const open = STUDIO_CORE_ACTIONS.find((a) => a.name === "studio_open");
  const r = await open.handler(
    {},
    { ctx: { port: 1 }, bootstrap: { issue: () => "c" }, opener: () => {} },
  );
  assert.equal(r.next, STUDIO_PRELOAD_HINT, "studio_open result");
  for (const rel of [
    ".playdreams/personas/jen/agent.md",
    ".playdreams/profiles/art/personas/jen/agent.md",
    ".claude/agents/jen.md",
  ])
    assert.ok(readFileSync(join(HARNESS, rel), "utf8").includes(CALL), rel);
});
