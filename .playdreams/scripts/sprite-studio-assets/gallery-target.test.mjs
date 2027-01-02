// The Studio page's edit target (plan 2026-11-18 §10, Task 12): per browser tab, never inherited,
// sent as X-PD-Edit-Target on writes only, asked for in-page on the first refused checkout write.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CANCELLED, EDIT_KEY } from "./gallery-target.js";
import { get, memStorage, post, server, TARGETS, tab, WT, WT2 } from "./gallery-target-testkit.mjs";
import {
  renderOverwrite,
  renderPicker,
  renderSavesTo,
  targetLabel,
} from "./gallery-target-view.js";

test("a tab opened via studio_open({ workdir }) writes to that checkout", async () => {
  const t = tab({ search: `?route=x&edit=${WT}` });
  assert.equal(t.et.get().checkoutId, WT);
  assert.deepEqual(t.urls, ["?route=x"], "the edit param is consumed from the address bar");
  const srv = server();
  const r = await post(t, srv, "export/hero/run");
  assert.equal(r.wrote, WT);
  assert.equal(t.asked.length, 0, "an agent-opened tab never asks");
  assert.equal(JSON.parse(t.storage.m.get(EDIT_KEY)).id, WT, "kept for this tab's reloads");
  // The label arrives from the picker data.
  await t.et.refresh();
  assert.equal(t.et.get().label, "Fix the hero run");
});

test("a directly opened tab with no config key has no target and asks only on the first checkout write", async () => {
  const t = tab();
  assert.equal(t.et.get(), null);
  const srv = server();
  await get(t, srv, "gallery?offset=0");
  await post(t, srv, "gallery/rescan");
  assert.equal(t.asked.length, 0, "reads and store-class writes do not ask");
  const r = await post(t, srv, "export/hero/run");
  assert.equal(r.wrote, WT);
  assert.equal(t.asked.length, 1);
  assert.match(t.asked[0].reason, /export/);
  await post(t, srv, "open/sheet/save");
  assert.equal(t.asked.length, 1, "asked once: the choice holds for the tab");
  assert.deepEqual(
    srv.seen.map((s) => [s.method, s.edit]),
    [
      ["GET", null],
      ["POST", null],
      ["POST", null],
      ["POST", WT],
      ["POST", WT],
    ],
  );
});

test("with studio.defaultEditDestination main a direct tab targets the primary tree without asking", async () => {
  const t = tab({ defaultEdit: "main" });
  const srv = server();
  assert.equal((await post(t, srv, "export/hero/run")).wrote, "w-main");
  assert.equal(t.asked.length, 0);
  assert.equal(t.et.get().label, "Main project");
  // Any other value is no default: the tab asks.
  const u = tab({ defaultEdit: "C:/somewhere" });
  await post(u, server(), "export/hero/run");
  assert.equal(u.asked.length, 1);
});

test("no-inherited-target: a second tab opened directly while an agent tab exists has no target", async () => {
  const agent = tab({ search: `?edit=${WT}`, name: "ss-agent" });
  assert.equal(agent.et.get().checkoutId, WT);
  // The browser copied the opener's sessionStorage into the new tab; its window name differs.
  const copied = memStorage(Object.fromEntries(agent.storage.m));
  const direct = tab({ storage: copied, name: "ss-direct" });
  assert.equal(direct.et.get(), null);
  // The same tab reloaded (same window name) keeps its own target.
  assert.equal(tab({ storage: copied, name: "ss-agent" }).et.get().checkoutId, WT);
});

test("two tabs with different targets write to their own checkouts", async () => {
  const a = tab({ search: `?edit=${WT}`, name: "ss-a" });
  const b = tab({ search: `?edit=${WT2}`, name: "ss-b" });
  const srv = server();
  assert.equal((await post(a, srv, "export/hero/run")).wrote, WT);
  assert.equal((await post(b, srv, "export/hero/run")).wrote, WT2);
  assert.equal((await post(a, srv, "open/sheet/save")).wrote, WT);
});

test("a cancelled picker is a refusal, not a write; a vanished target asks again and retries", async () => {
  const t = tab({ answer: null });
  const srv = server();
  await assert.rejects(post(t, srv, "export/hero/run"), (e) => e.code === CANCELLED);
  assert.equal(srv.seen.length, 1, "no retry after a cancel");
  const gone = tab({ search: "?edit=w-dddddddddddd", answer: WT2 });
  assert.equal((await post(gone, srv, "export/hero/run")).wrote, WT2);
  assert.equal(gone.asked.length, 1);
  // The worktree vanished and the user cancels the re-pick: refused, no fallback to main.
  const srv2 = server();
  const lost = tab({ search: "?edit=w-dddddddddddd", answer: null });
  await assert.rejects(post(lost, srv2, "export/hero/run"), (e) => e.code === CANCELLED);
  assert.equal(lost.asked.length, 1, "sent back to the picker");
  assert.deepEqual(
    srv2.seen.map((s) => s.edit),
    ["w-dddddddddddd"],
    "never retried, never main",
  );
  assert.equal(lost.et.get(), null, "the vanished target is dropped");
});

test("blocked sessionStorage keeps the target in memory for the tab", async () => {
  const boom = () => {
    throw new Error("blocked");
  };
  const t = tab({
    search: `?edit=${WT}`,
    storage: { getItem: boom, setItem: boom, removeItem: boom },
  });
  assert.equal(t.et.get().checkoutId, WT);
  assert.equal((await post(t, server(), "export/hero/run")).wrote, WT);
});

test("the grid is identical with and without a target: reads never carry the header", async () => {
  const srv = server();
  const without = await get(tab(), srv, "gallery?offset=0&versions=1");
  const withT = await get(tab({ search: `?edit=${WT}` }), srv, "gallery?offset=0&versions=1");
  assert.deepEqual(withT, without);
  assert.deepEqual(
    srv.seen.map((s) => s.edit),
    [null, null],
  );
});

test("the picker preselects nothing and shows raw folders and branches only in its details line", () => {
  const html = renderPicker({ targets: TARGETS, reason: "export the sheet" });
  assert.doesNotMatch(
    html,
    /checked|aria-selected="true"|aria-pressed="true"|autofocus|data-current/,
  );
  const outside = html.replace(/<details[\s\S]*?<\/details>/g, "");
  for (const { detail: d } of TARGETS) {
    assert.ok(!outside.includes(d.folder) && !outside.includes(d.branch), `${d.folder} leaks`);
    assert.ok(html.includes(d.folder) && html.includes(d.branch), "they are in the details line");
  }
  assert.match(outside, /Main project/);
  assert.match(outside, /Fix the hero run/);
  assert.match(outside, /Working copy · changed 3 h ago/);
  assert.equal((html.match(/data-target=/g) ?? []).length, 3, "one choice per checkout");
});

test("the picker and the overwrite confirm are in-page panels: no confirm(), prompt() or overlay", () => {
  const src = ["gallery-target.js", "gallery-target-view.js"]
    .map((f) => readFileSync(new URL(`./${f}`, import.meta.url), "utf8"))
    .join("\n");
  assert.doesNotMatch(
    src,
    /\b(confirm|prompt|alert)\(|showModal|aria-modal|position:\s*fixed|scrim|backdrop/,
  );
});

test("labels: Main project, task, commit, working copy", () => {
  assert.equal(targetLabel(TARGETS[0]), "Main project");
  assert.equal(targetLabel(TARGETS[1]), "Fix the hero run");
  assert.equal(
    targetLabel({ label: "Hero run", labelSource: "commit" }),
    "Latest change: Hero run",
  );
  assert.equal(targetLabel({ label: null, changedAgo: 90e3 }), "Working copy · changed 1 min ago");
  assert.equal(targetLabel({ label: null, changedAgo: null }), "Working copy");
  assert.equal(renderSavesTo(null), "");
  assert.match(
    renderSavesTo({ checkoutId: WT, label: "<b>x</b>" }),
    /Saves to: <b>&lt;b&gt;x&lt;\/b&gt;<\/b>.*Change/,
  );
  const ow = renderOverwrite({ files: ["art/hero.png", "art/<x>.png"], label: "Main project" });
  assert.match(ow, /art\/hero\.png/);
  assert.match(ow, /&lt;x&gt;/);
  assert.match(ow, /data-overwrite="yes"/);
});
