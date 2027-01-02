// studio-bootstrap: a code carries the link whose studio_open issued it, and redeem returns it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createBootstrap } from "./studio-bootstrap.mjs";

const ctx = { hostLinkId: "lnk_host", token: "t", pageKey: "k", generation: "g" };

test("the code carries openerLinkId and redeem returns it", () => {
  const b = createBootstrap({ ctx });
  const code = b.issue({ openerLinkId: "lnk_two" });
  const r = b.redeem(code);
  assert.equal(r.ok, true);
  assert.equal(r.body.openerLinkId, "lnk_two");
  assert.equal(b.redeem(b.issue()).body.openerLinkId, null, "no opener (studio.mjs open)");
  assert.equal(b.redeem(b.issue({ openerLinkId: 5 })).body.openerLinkId, null);
});
