// char_publish behind the approval card (plan 2026-12-20 Task 11): a call with no approval gets the
// card and a frozen plan; only the human's approved card publishes, once, exactly the stored plan,
// into a temp export folder; a stale plan, a used or rejected card and a moved manifest are refused.
// The fixture is the plugin's own reviewed tint job (studio-plugins/characters/tests/publish-fixture.mjs).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import {
  planPublish,
  publishAction,
  publishTint,
} from "../../studio-plugins/characters/plugin.mjs";
import { publishFixture } from "../../studio-plugins/characters/tests/publish-fixture.mjs";
import { planDigestOf, readPlan } from "../art-plan-store.mjs";
import { escapesDir } from "../lib/win-cmd.mjs";
import { ACTIONS, invoke } from "./action-registry.mjs";
import { approvePagePublish, charPublishEntry } from "./actions-char-publish.mjs";
import { createApprovals } from "./approvals.mjs";

const PAGE_KEY = "k".repeat(64);
const sha = (b) => createHash("sha256").update(b).digest("hex");
const fixtureFile = (p) =>
  readFileSync(new URL(`../../studio-plugins/characters/fixtures/${p}`, import.meta.url));
const lantern = fixtureFile("lantern.glb");
const clip = Buffer.from(`${JSON.stringify({ name: "blink", dur: 1 })}\n`);
const atlas = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(16)]);
const extras = () => ({
  items: [
    {
      id: "lantern",
      rev: `sha256:${sha(fixtureFile("lantern.json"))}`,
      glb: lantern,
      license: { id: "CC0-1.0", source: "blender/lantern.py", author: "PlayDreams" },
    },
  ],
  faceClips: [{ name: "blink", dur: 1, bytes: clip }],
  eyeAtlas: { bytes: atlas },
});

// The fixture removes its temp dir in t.after; the job store must close first (Windows EPERM).
const withSetup = (fn) => async (t) => {
  const s = await setup(t);
  try {
    await fn(s);
  } finally {
    s.ctx.localJobs.close();
  }
};

async function setup(t) {
  const f = await publishFixture(t);
  let v2 = extras();
  f.ctx.publishExtras = () => v2;
  const entry = charPublishEntry({
    planPublish,
    publishTint,
    action: publishAction,
    host: () => f.ctx,
  });
  const approvals = createApprovals({ pageKey: PAGE_KEY });
  const deps = { studio: { root: join(f.root, "store") } };
  const run = (args) =>
    invoke(
      "char_publish",
      args,
      { via: "mcp", linkId: "lnk_test" },
      {
        actions: [entry],
        deps,
        approvals,
      },
    );
  const exportDir = join(f.root, "export");
  return {
    ...f,
    exportDir,
    approvals,
    run,
    deps,
    setExtras: (next) => {
      v2 = next;
    },
  };
}

test("char_publish is registered destructive, write, checkout-fenced and buttonless", () => {
  const e = ACTIONS.find((a) => a.name === "char_publish");
  assert(e, "char_publish is in the action registry");
  assert.equal(e.destructive, true);
  assert.equal(e.paid, false);
  assert.equal(e.scope, "write");
  assert.equal(e.target, "checkout");
  assert.equal(e.button, false);
  assert.deepEqual(e.annotations, { readOnlyHint: false, destructiveHint: true });
  assert.equal(typeof e.resolve, "function");
  assert.equal(e.schema.properties.decision, undefined, "no request field carries an approval");
});

test(
  "no approval: needs_confirmation with the frozen plan's digest, and nothing is written",
  withSetup(async (s) => {
    const q = await s.run(s.input);
    assert.equal(q.status, "needs_confirmation", JSON.stringify(q));
    assert.match(q.requestId, /^apr_[0-9a-f]{24}$/);
    const [card] = s.approvals.pending();
    assert.equal(card.requestId, q.requestId);
    assert.match(card.planDigest, /^[0-9a-f]{64}$/);
    const plan = readPlan(s.deps.studio.root, card.planDigest);
    assert.equal(planDigestOf(plan), card.planDigest);
    assert.deepEqual(
      [
        plan.v,
        plan.action,
        plan.id,
        plan.rev,
        plan.profile,
        plan.destination,
        plan.prevManifestHash,
      ],
      [1, "char_publish", "hero", s.input.revision, "web-three", "export", null],
    );
    assert.match(plan.outputSha256, /^sha256:[0-9a-f]{64}$/);
    assert.match(plan.extrasSha256, /^[0-9a-f]{64}$/);
    // The card lists the extras: one item, one face clip and the eye atlas.
    assert.deepEqual(plan.includes, {
      sockets: 0,
      loadouts: 0,
      items: 1,
      springs: 0,
      faceClips: 1,
      eyeAtlas: true,
    });
    assert.deepEqual(readdirSync(s.exportDir), []);
  }),
);

test(
  "an approved card publishes the plan into the temp export dir once; the manifest records the request id",
  withSetup(async (s) => {
    assert(!escapesDir(relative(tmpdir(), s.exportDir)), "the game dir is a temp dir");
    const q = await s.run(s.input);
    s.approvals.decide(q.requestId, { decision: "approve" });
    const out = await s.run({ ...s.input, approval_request: q.requestId });
    assert.equal(out.status, "published", JSON.stringify(out));
    const bytes = readFileSync(s.manifest);
    assert.equal(out.manifestHash, sha(bytes));
    const manifest = JSON.parse(bytes);
    const entry = manifest.characters.hero;
    assert.equal(entry.approval, q.requestId);
    assert.equal(entry.rev, s.input.revision);
    assert.deepEqual(
      readFileSync(join(s.exportDir, entry.files.default.path)),
      readFileSync(s.source),
    );
    // The v2 multi-file branch: the item GLB, the face clip and the eye atlas, each by digest.
    const item = manifest.items.lantern;
    assert.equal(item.path, `items/lantern.${sha(lantern)}.glb`);
    assert.deepEqual(readFileSync(join(s.exportDir, item.path)), lantern);
    assert.deepEqual(readFileSync(join(s.exportDir, entry.faceClips[0].path)), clip);
    assert.deepEqual(readFileSync(join(s.exportDir, entry.eyeAtlas.path)), atlas);
    assert.deepEqual(readdirSync(s.exportDir).sort(), ["hero", "items", "manifest.json"]);
    // A denied replay: the used confirm never runs the handler again.
    const again = await s.run({ ...s.input, approval_request: q.requestId });
    assert.equal(again.code, "APPROVAL_USED", JSON.stringify(again));
    assert.deepEqual(readFileSync(s.manifest), bytes);
  }),
);

test(
  "a rejected card and an unknown id publish nothing",
  withSetup(async (s) => {
    const q = await s.run(s.input);
    s.approvals.decide(q.requestId, { decision: "reject" });
    const r = await s.run({ ...s.input, approval_request: q.requestId });
    assert.equal(r.code, "APPROVAL_REJECTED", JSON.stringify(r));
    const u = await s.run({ ...s.input, approval_request: `apr_${"0".repeat(24)}` });
    assert.equal(u.code, "UNKNOWN_APPROVAL", JSON.stringify(u));
    assert.equal(existsSync(s.manifest), false);
  }),
);

test(
  "a stale plan fails: the reviewed content changed after the quote",
  withSetup(async (s) => {
    const q = await s.run(s.input);
    s.approvals.decide(q.requestId, { decision: "approve" });
    s.setExtras({ ...extras(), faceClips: [] });
    const r = await s.run({ ...s.input, approval_request: q.requestId });
    assert.equal(r.code, "PLAN_CHANGED", JSON.stringify(r));
    assert.equal(existsSync(s.manifest), false);
    // The plugin itself refuses a plan that is not the live snapshot, whatever the approval id.
    const live = planPublish(s.ctx, undefined, s.input);
    await assert.rejects(
      publishTint(s.ctx, { ...live, outputSha256: `sha256:${"0".repeat(64)}` }, q.requestId),
      { code: "PLAN_CHANGED", status: 409 },
    );
    await assert.rejects(
      publishTint(s.ctx, live, "not-an-approval"),
      /Character publish unavailable/,
    );
    await assert.rejects(s.run({ ...s.input, revision: `r1-${"0".repeat(64)}` }), {
      code: "PUBLISH_REFUSED",
    });
    assert.equal(existsSync(s.manifest), false);
  }),
);

test(
  "a manifest that moved after the approval is refused 409 MANIFEST_MOVED",
  withSetup(async (s) => {
    const q = await s.run(s.input);
    s.approvals.decide(q.requestId, { decision: "approve" });
    const confirm = s.approvals.confirm;
    // Another writer replaces the destination manifest between the approval and the commit.
    s.approvals.confirm = async (...a) => {
      const gate = await confirm(...a);
      writeFileSync(s.manifest, "{}");
      return gate;
    };
    await assert.rejects(s.run({ ...s.input, approval_request: q.requestId }), {
      code: "MANIFEST_MOVED",
      status: 409,
    });
    assert.equal(readFileSync(s.manifest, "utf8"), "{}");
    assert.deepEqual(readdirSync(s.exportDir), ["manifest.json"]);
  }),
);

test(
  "the page route: the page key is the human's click; without it a card is pushed",
  withSetup(async (s) => {
    const cfg = { root: s.deps.studio.root, approvals: s.approvals };
    const plan = planPublish(s.ctx, undefined, s.input);
    const none = await approvePagePublish({ root: cfg.root }, { headers: {} }, plan);
    assert.equal(none.code, "APPROVAL_UNAVAILABLE");
    const card = await approvePagePublish(cfg, { headers: {} }, plan);
    assert.equal(card.status, "needs_confirmation");
    const keyed = await approvePagePublish(cfg, { headers: { "x-pd-page-key": PAGE_KEY } }, plan);
    assert.equal(keyed.status, "approved");
    assert.match(keyed.approval, /^apr_[0-9a-f]{24}$/);
    assert.deepEqual(keyed.plan, JSON.parse(JSON.stringify(plan)));
    const out = await publishTint(s.ctx, keyed.plan, keyed.approval);
    assert.equal(out.status, "published");
    assert.equal(JSON.parse(readFileSync(s.manifest)).characters.hero.approval, keyed.approval);
  }),
);

test(
  "the page route's card carries the frozen plan and its digest, like the MCP card",
  withSetup(async (s) => {
    const pushed = [];
    const approvals = createApprovals({ pageKey: PAGE_KEY, broadcast: (_e, d) => pushed.push(d) });
    const cfg = { root: s.deps.studio.root, approvals };
    const plan = planPublish(s.ctx, undefined, s.input);
    const q = await approvePagePublish(cfg, { headers: {} }, plan);
    assert.equal(q.status, "needs_confirmation");
    const [card] = pushed;
    assert.equal(card.requestId, q.requestId);
    assert.match(card.planDigest ?? "", /^[0-9a-f]{64}$/, "the card names the frozen plan");
    assert.deepEqual(card.plan, readPlan(cfg.root, card.planDigest));
    assert.deepEqual(
      [card.plan.id, card.plan.rev, card.plan.destination, card.plan.profile],
      ["hero", s.input.revision, "export", "web-three"],
    );
    assert.deepEqual(card.plan.includes, {
      sockets: 0,
      loadouts: 0,
      items: 1,
      springs: 0,
      faceClips: 1,
      eyeAtlas: true,
    });
    // The approved card publishes once through the header; a changed plan is refused.
    approvals.decide(q.requestId, { decision: "approve" });
    const hdr = { headers: { "x-pd-approval": q.requestId } };
    const ok = await approvePagePublish(cfg, hdr, plan);
    assert.equal(ok.status, "approved");
    assert.equal(ok.approval, q.requestId);
    const again = await approvePagePublish(cfg, hdr, plan);
    assert.equal(again.code, "APPROVAL_USED");
  }),
);

test("a refusal the agent can act on keeps its code and text; any other stays private", async () => {
  const thrown = (e) =>
    charPublishEntry({
      planPublish: () => {
        throw e;
      },
      publishTint,
      action: publishAction,
      host: () => ({}),
    }).resolve({}, { studio: { root: tmpdir() } }, {});
  for (const code of ["MANIFEST_TOO_LARGE", "VALUES_UNREADABLE"])
    assert.throws(() => thrown(Object.assign(new Error("why"), { code })), {
      code,
      status: 409,
      message: "why",
    });
  assert.throws(() => thrown(Object.assign(new Error("secret"), { code: "EPERM" })), {
    code: "PUBLISH_REFUSED",
  });
  assert.equal(Object.hasOwn(publishAction.schema.properties, "planDigest"), false);
});
