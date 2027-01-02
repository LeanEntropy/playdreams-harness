import assert from "node:assert/strict";
import { test } from "node:test";
import { pdTools } from "./pd-tools.mjs";

test("pd_status answers without a studio, and says nothing about a push into the session", async () => {
  const r = await pdTools({ getConfig: () => ({}) })
    .find((t) => t.name === "pd_status")
    .handler();
  const status = r?.content ? JSON.parse(r.content[0].text) : r;
  assert.equal(typeof status, "object");
  assert.equal("channel" in status, false);
});
