// The pull wording on a waiting studio message (plan Phase 4, Codex): a link whose client is not
// Claude Code gets nothing pushed, so the page asks the artist to prompt that session; Codex is
// named when its clientInfo.name says so. Loaded by the browser and by node:test alike.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pullHint } from "./studio-delivery.js";

test("Claude Code keeps the terminal-turn wording", () => {
  assert.equal(
    pullHint({ client: "claude-code" }),
    " · Jen reads messages on your next terminal turn",
  );
});

test("a Codex link is told to ask the Codex session", () => {
  for (const client of ["codex", "codex-mcp-client", "Codex CLI"])
    assert.equal(pullHint({ client }), " · ask your Codex session to check the studio", client);
});

test("any other client gets the generic pull wording naming it; unknown says that session", () => {
  assert.equal(pullHint({ client: "cursor" }), " · ask your cursor session to check the studio");
  assert.equal(pullHint({ client: null }), " · ask that session to check the studio");
  assert.equal(pullHint(undefined), " · ask that session to check the studio");
  assert.ok(pullHint({ client: "x".repeat(200) }).length < 90, "a long name is capped");
});

test("the agent behind a link is Jen in Claude Code, Codex by name, else the client", async () => {
  const { agentName } = await import("./studio-delivery.js");
  assert.equal(agentName({ client: "claude-code" }), "Jen");
  assert.equal(agentName({ client: "codex-mcp-client" }), "Codex");
  assert.equal(agentName({ client: "cursor" }), "cursor");
  assert.equal(agentName(undefined), "your session");
});

test("a Claude Code link says listening or away from the host's waiter check", () => {
  assert.equal(pullHint({ client: "claude-code", listening: true }), " · Jen is listening");
  assert.equal(
    pullHint({ client: "claude-code", listening: false }),
    " · Jen is away: type anything in her terminal",
  );
  assert.equal(
    pullHint({ client: "codex", listening: false }),
    " · ask your Codex session to check the studio",
  );
});
