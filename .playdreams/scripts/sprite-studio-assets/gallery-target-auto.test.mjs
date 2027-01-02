// The edit target picks the main project by itself only when nothing else exists (owner, plan
// 2026-11-18 §10): no linked worktree at all. A tab whose own target vanished always re-asks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CANCELLED } from "./gallery-target.js";
import { post, server, TARGETS, tab, WT } from "./gallery-target-testkit.mjs";
import { renderSavesTo } from "./gallery-target-view.js";
import { EDIT_TARGET_HEADER } from "./ss-common.js";

test("with only the main project and no worktree, a direct tab targets main without asking", async () => {
  const onlyMain = [TARGETS[0]];
  const t = tab({ targets: () => onlyMain });
  assert.equal((await post(t, server(), "export/hero/run")).wrote, "w-main");
  assert.equal(t.asked.length, 0, "nothing to choose: no picker");
  assert.equal(t.et.get().label, "Main project");
  assert.match(renderSavesTo(t.et.get()), /Saves to: <b>Main project<\/b>/);
  // On a rendered page it is applied up front, so the line shows before any write.
  const eager = tab({ targets: () => onlyMain });
  assert.equal((await eager.et.applyDefault()).checkoutId, "w-main");
  // Any linked worktree: ask as before.
  const two = tab({ targets: () => TARGETS.slice(0, 2) });
  assert.equal(await two.et.applyDefault(), null);
  await post(two, server(), "export/hero/run");
  assert.equal(two.asked.length, 1);
});

test("a vanished target never auto-selects main, even when main is the only checkout left", async () => {
  let list = TARGETS.slice(0, 2);
  const t = tab({ search: `?edit=${WT}`, targets: () => list, answer: "w-main" });
  list = [TARGETS[0]]; // the worktree was deleted
  const srv = server();
  const fetch = srv.fetch;
  srv.fetch = (url, init) =>
    init.headers[EDIT_TARGET_HEADER] === WT
      ? {
          ok: false,
          status: 400,
          json: async () => ({ ok: false, code: "WORKDIR_UNKNOWN", error: "gone" }),
        }
      : fetch(url, init);
  assert.equal((await post(t, srv, "export/hero/run")).wrote, "w-main");
  assert.equal(t.asked.length, 1, "re-asked although main is the only choice");
  // Dropped by a refresh (the label check) rather than a refused write: the same.
  const r = tab({ search: `?edit=${WT}`, targets: () => [TARGETS[0]], answer: null });
  assert.equal(await r.et.refresh(), null);
  assert.equal(await r.et.applyDefault(), null, "not applied up front either");
  await assert.rejects(post(r, server(), "export/hero/run"), (e) => e.code === CANCELLED);
  assert.equal(r.asked.length, 1);
});
