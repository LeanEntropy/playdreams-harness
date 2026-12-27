// A paid video that arrives late never replaces a take that was chosen meanwhile: it is saved, can
// be approved, and the user is told. Without a later choice it is chosen by itself, as always.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { stubProvider } from "./lib/sprite-studio-take-fixtures.mjs";
import { paidProject } from "./playdreams-mcp/studio-paid-testkit.mjs";
import { reserve } from "./sprite-studio-budget.mjs";
import { generateTakes } from "./sprite-studio-generate.mjs";
import { finalizeJob, patchJobRecord } from "./sprite-studio-jobs.mjs";
import { withPaidJobs } from "./sprite-studio-paid-report.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { mutateCharacter, readCharacter } from "./sprite-studio-store-core.mjs";
import { choiceNow, recordGenerated } from "./sprite-studio-take-choice.mjs";
import { readTakeJob, submitTake, takeLocator } from "./sprite-studio-take-run.mjs";
import { allocateTake, approveTake, recordClean } from "./sprite-studio-takes.mjs";
import * as omni from "./video-providers/omni.mjs";

const A = { characterId: "goblin", actionId: "walk" };
const MODEL = "gemini-omni-1.2-flash";
const iso = () => new Date().toISOString();
const recipe = (n) => ({ source: "generated-video", sourceSha: String(n), cleaner: null });
const action = (root) => readCharacter(root, "goblin").actions.find((a) => a.id === "walk");
const chosen = (root) => action(root).selectedTake;
const of = (takeId) => ({ ...A, takeId });

/** Send one video as generateTakes does; `op` names its batch. `old`: by a version without the note. */
async function send(
  root,
  op = `op_${Math.random().toString(36).slice(2)}`,
  { old, sent, checkout } = {},
) {
  const choiceAtSend = sent ?? choiceNow(root, A, checkout?.checkoutId ?? null);
  const { takeId } = allocateTake(root, A.characterId, A.actionId);
  reserve(root, {
    ...{ operationId: `${op}_${takeId}`, idempotencyKey: takeId, count: 1, worstCaseUsd: 0.33 },
    ...{ caps: { perRunUsd: 50, perDayUsd: 50, approvalAboveUsd: 50 }, approved: true },
    ...{ runStartedAt: iso(), models: MODEL, allocate: () => [takeId] },
  });
  await submitTake(
    root,
    of(takeId),
    {
      ...{ operationId: `${op}_${takeId}`, clientRequestId: takeId, idempotencyKey: takeId },
      ...{ request: { modelId: MODEL, prompt: "x" }, estimatedUsd: 0.33, reservedUsd: 0.33 },
      ...{ providerId: "google", modelId: MODEL, promptSha256: "d" },
      ...(old ? {} : { choiceAtSend }),
      ...(checkout ? { checkout } : {}),
    },
    { provider: stubProvider(), ctx: {} },
  );
  patchJobRecord(root, takeId, { operationId: op }, { locator: takeLocator(root, of(takeId)) });
  return takeId;
}
const arrive = (root, takeId) =>
  recordGenerated(root, of(takeId), { recipe: recipe(takeId), cleanCount: 8, now: iso });
const upload = (root) => {
  const { takeId } = allocateTake(root, A.characterId, A.actionId);
  recordClean(root, ...Object.values(of(takeId)), { recipeHash: "a".repeat(64), frameCount: 8 });
  return takeId;
};
/** What is built on the chosen take: a sheet and the frames picked for it. */
const build = (root) =>
  mutateCharacter(root, A.characterId, (d) => {
    const a = d.actions.find((x) => x.id === A.actionId);
    a.artifacts = { ...a.artifacts, sheet: { recipeHash: "b".repeat(64) } };
  });

test("nothing was chosen since it was sent: the new take is chosen, as before", async () => {
  const { store } = paidProject();
  const first = await send(store);
  assert.deepEqual(arrive(store, first), { keptTake: null });
  assert.equal(chosen(store), first);
  build(store);
  const second = await send(store); // a redo, sent while the first was in use
  assert.deepEqual(arrive(store, second), { keptTake: null });
  assert.equal(chosen(store), second);
});

test("another take was chosen since: the late one is saved unchosen and nothing built goes stale", async () => {
  const { store } = paidProject();
  const late = await send(store);
  const mine = upload(store);
  build(store);
  const before = readCharacter(store, "goblin");
  assert.deepEqual(arrive(store, late), { keptTake: mine });
  assert.deepEqual(readCharacter(store, "goblin"), before, "not even the revision changed");
  const { rev } = before;
  approveTake(store, ...Object.values(of(late)), { ifMatchRev: rev });
  assert.equal(chosen(store), late, "the user can still choose it");
});

test("work on the chosen take, or approving it again, counts as a choice", async () => {
  const { store } = paidProject();
  const a = await send(store);
  arrive(store, a);
  const late = await send(store);
  build(store);
  assert.deepEqual(arrive(store, late), { keptTake: a });
  const later = await send(store);
  const { rev } = readCharacter(store, "goblin");
  approveTake(store, ...Object.values(of(a)), { ifMatchRev: rev });
  assert.deepEqual(arrive(store, later), { keptTake: a });
});

test("a batch chooses its latest take until a person approves one", async () => {
  const { store } = paidProject();
  const sent = choiceNow(store, A, null);
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push(await send(store, "op_batch", { sent }));
  arrive(store, ids[0]);
  assert.deepEqual(arrive(store, ids[1]), { keptTake: null });
  assert.equal(chosen(store), ids[1]);
  const { rev } = readCharacter(store, "goblin");
  approveTake(store, ...Object.values(of(ids[1])), { ifMatchRev: rev });
  assert.deepEqual(arrive(store, ids[2]), { keptTake: ids[1] });
});

test("a video of another request that arrived meanwhile is kept too", async () => {
  const { store } = paidProject();
  const late = await send(store);
  const redo = await send(store);
  arrive(store, redo);
  assert.deepEqual(arrive(store, late), { keptTake: redo });
});

test("a job of an older version changes no choice, and is chosen when there is none", async () => {
  const { store } = paidProject();
  const first = await send(store, undefined, { old: true });
  const late = await send(store, undefined, { old: true });
  assert.deepEqual(arrive(store, first), { keptTake: null });
  assert.deepEqual(arrive(store, late), { keptTake: first });
});

test("a job of a linked checkout looks at that checkout's choice, never at main's", async () => {
  const { store } = paidProject();
  const checkout = { checkoutId: `w-${"a".repeat(12)}`, root: null };
  const linked = () => choiceNow(store, A, checkout.checkoutId).selectedTake;
  const land = (takeId) =>
    recordGenerated(store, of(takeId), {
      ...{ recipe: recipe(takeId), cleanCount: 8, now: iso, target: checkout },
    });
  const first = await send(store, undefined, { checkout });
  assert.deepEqual(land(first), { keptTake: null });
  assert.equal(linked(), first);
  assert.equal(chosen(store), null);
  const second = await send(store, undefined, { checkout });
  const mains = upload(store); // a choice in main is not one here
  assert.deepEqual(land(second), { keptTake: null });
  assert.equal(linked(), second);
  assert.equal(chosen(store), mains);
});

test("generateTakes notes the choice with each job", async () => {
  const { store } = paidProject();
  const mine = upload(store);
  const out = await generateTakes(
    store,
    {
      ...{ ...A, model: MODEL, prompt: "x", durationSec: 4, aspectRatio: "16:9" },
      ...{ resolution: "720p", conditioning: "start", conditioningImages: {}, count: 1 },
      ...{ operationId: "op_g", idempotencyKey: "g", approved: true, runStartedAt: iso() },
      caps: { perRunUsd: 50, perDayUsd: 50, approvalAboveUsd: 50 },
    },
    { provider: { ...stubProvider(), info: omni.info, estimateCost: omni.estimateCost }, ctx: {} },
  );
  const rec = readTakeJob(store, of(out.takeIds[0]));
  assert.equal(rec.choiceAtSend.selectedTake, mine);
});

test("the session is told once about a video that arrived unchosen", async () => {
  const { store } = paidProject();
  const late = await send(store);
  const mine = upload(store);
  const { keptTake } = arrive(store, late);
  mkdirSync(paths(store).takeDir(...Object.values(of(late))), { recursive: true });
  finalizeJob(store, late, {
    ...{ jobState: "succeeded", billing: { billingStatus: "charged", actualUsd: 0.33 } },
    ...{ result: { import: { keptTake } }, locator: takeLocator(store, of(late)) },
  });
  const answer = async () => ({ content: [{ type: "text", text: "ok" }] });
  const call = withPaidJobs(answer, () => store);
  const text = (await call("art_list", {})).content.at(-1).text;
  assert.match(text, new RegExp(`goblin/walk/${late} \\(${mine} stays chosen\\).*Tell the user`));
  assert.equal((await call("art_list", {})).content.length, 1, "once per session");
  const { rev } = readCharacter(store, "goblin");
  approveTake(store, ...Object.values(of(late)), { ifMatchRev: rev });
  const next = withPaidJobs(answer, () => store);
  assert.equal((await next("art_list", {})).content.length, 1, "not after it was chosen");
});
