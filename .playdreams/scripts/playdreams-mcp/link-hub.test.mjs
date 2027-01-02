// link-hub register: a link keeps its place and its process id when it registers again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createLinkHub } from "./link-hub.mjs";

test("a link that registers again is the same link, with its new facts", () => {
  const hub = createLinkHub({});
  hub.register({ linkId: "lnk_a", pid: 1, client: "codex-mcp-client" });
  hub.register({ linkId: "lnk_a", pid: 1, client: "codex-mcp-client", session: "t-1" });
  assert.deepEqual(
    hub.list().map((l) => [l.linkId, l.pid, l.session]),
    [["lnk_a", 1, "t-1"]],
  );
  hub.unregister("lnk_a");
  assert.equal(hub.has("lnk_a"), false);
});
