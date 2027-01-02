// The hint on a waiting studio message names the session the artist has to ask.
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentName, pullHint } from "./studio-delivery.js";

test("the agent behind a link is Codex by name, else the client, else your session", () => {
  assert.equal(agentName({ client: "codex-mcp-client" }), "Codex");
  assert.equal(agentName({ client: "cursor" }), "cursor");
  for (const link of [undefined, null, {}, { client: 7 }])
    assert.equal(agentName(link), "your session");
});

test("the hint asks for that session", () => {
  assert.equal(
    pullHint({ client: "codex-mcp-client" }),
    " · ask your Codex session to check the studio",
  );
  assert.equal(pullHint({ client: "cursor" }), " · ask your cursor session to check the studio");
  assert.equal(pullHint(undefined), " · ask that session to check the studio");
});
