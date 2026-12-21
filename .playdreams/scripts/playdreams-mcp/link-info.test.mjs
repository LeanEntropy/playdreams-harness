// link-info: the registration a link sends; claudePid from CLAUDE_PID, else the server's parent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkInfoOf } from "./link-info.mjs";

const base = { linkId: "lnk_a", pid: 5, root: ".", startedAt: "t", getClient: () => null };
const info = (env, ppid) => linkInfoOf({ ...base, env, ppid, getChannel: () => false })();

test("CLAUDE_PID wins, ppid is the fallback", () => {
  assert.equal(info({ CLAUDE_PID: "4321" }, 99).claudePid, 4321);
  assert.equal(info({}, 99).claudePid, 99);
  assert.equal(info({ CLAUDE_PID: "nope" }, 99).claudePid, 99);
  assert.equal(info({ CLAUDE_CODE_SESSION_ID: "S1" }, 99).session, "S1");
});
