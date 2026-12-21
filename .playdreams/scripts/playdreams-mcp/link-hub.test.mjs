// link-hub register: claudePid (the Claude Code process, stable across /clear) is kept only as a
// positive integer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createLinkHub } from "./link-hub.mjs";

test("claudePid must be a positive integer, else it is dropped", () => {
  const hub = createLinkHub({});
  const reg = (claudePid) => hub.register({ linkId: "lnk_a", pid: 1, claudePid }).claudePid;
  assert.equal(reg(4321), 4321);
  for (const bad of [0, -1, 1.5, "4321", null, undefined, Number.MAX_SAFE_INTEGER + 2])
    assert.equal(reg(bad), null, String(bad));
  assert.equal(hub.list()[0].claudePid, null);
});
