// The version viewer's Import button (plan 2026-11-18 §13, Task 11): markup per version (hidden
// where the tab's target already holds it) and the import flow — target from ensureTarget only,
// overwrite through the in-page confirm, CHANGED and Cancel handled without a write.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { importAction, runImport } from "./gallery-import.js";
import { CANCELLED } from "./gallery-target.js";

const V = { sha256: "a".repeat(64), rev: "b".repeat(64), checkouts: ["w-111111111111"] };
const MAIN = { checkoutId: "w-main", label: "Main project" };

test("Import to <label> on a version the target lacks; hidden where it already holds it", () => {
  assert.match(importAction(V, MAIN), /data-import="a{64}"[^>]*>Import to Main project</);
  assert.equal(importAction(V, { checkoutId: "w-111111111111", label: "x" }), "");
  assert.match(importAction(V, null), />Import…</, "no target yet: the click asks");
});

test("the import posts the version with the target from ensureTarget, never from the version", async () => {
  const posts = [];
  const reasons = [];
  const out = await runImport("p-".padEnd(26, "0"), V, {
    ensure: async (r) => {
      reasons.push(r);
      return MAIN;
    },
    post: async (b) => posts.push(b),
  });
  assert.equal(out, "imported");
  assert.deepEqual(reasons, ["import"]);
  assert.deepEqual(posts, [{ pathId: "p-".padEnd(26, "0"), sha256: V.sha256, rev: V.rev }]);
  const held = await runImport("p-x", V, {
    ensure: async () => ({ checkoutId: "w-111111111111", label: "A" }),
    post: async () => assert.fail("no post"),
  });
  assert.equal(held, "held");
});

test("overwrite asks in-page; declined writes nothing more; accepted retries with confirm", async () => {
  const refuse = Object.assign(new Error("differs"), {
    code: "OVERWRITE_NEEDS_CONFIRM",
    details: { files: ["art/hero.png"] },
  });
  const seen = [];
  const posts = [];
  const post = async (b) => {
    posts.push(b);
    if (!b.confirmOverwrite) throw refuse;
  };
  const ensure = async () => MAIN;
  const no = await runImport("p-x", V, {
    ensure,
    post,
    confirm: async (files, label) => {
      seen.push([files, label]);
      return false;
    },
  });
  assert.equal(no, "declined");
  assert.deepEqual(seen, [[["art/hero.png"], "Main project"]]);
  assert.equal(posts.length, 1);
  const yes = await runImport("p-x", V, { ensure, post, confirm: async () => true });
  assert.equal(yes, "imported");
  assert.equal(posts.at(-1).confirmOverwrite, true);
});

test("CHANGED and a cancelled picker end without a write; no native dialog anywhere", async () => {
  const changed = Object.assign(new Error("moved"), { code: "CHANGED" });
  const r = await runImport("p-x", V, {
    ensure: async () => MAIN,
    post: async () => {
      throw changed;
    },
  });
  assert.equal(r, "changed");
  const c = await runImport("p-x", V, {
    ensure: async () => {
      throw Object.assign(new Error("no"), { code: CANCELLED });
    },
    post: async () => assert.fail("no post"),
  });
  assert.equal(c, "cancelled");
  const src = readFileSync(new URL("./gallery-import.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\b(confirm|alert|prompt)\s*\(/);
});
