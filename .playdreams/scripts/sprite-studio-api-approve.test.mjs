// M3 Task 11 — the take-approval HTTP route: POST takes/<c>/<a>/<t>/approve. It goes through the
// picker gate (token + exact Host, Origin on the mutation), sets selectedTake through recordClean's
// If-Match transaction (a stale rev -> REVISION_CONFLICT), and GET frames carries the take chips data.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  callPicker as call,
  pickerCtx as ctxOf,
  importFixtureTake,
  makeRepo,
} from "./lib/sprite-studio-take-fixture.mjs";
import { TOKEN_HEADER } from "./sprite-studio-auth.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const rev = (root) => readCharacter(root, "hero").rev;
const ifMatch = (root) => ({ "if-match": String(rev(root)) });
const twoTakes = (prefix) => {
  const { repo, root } = makeRepo(prefix);
  importFixtureTake(root, { count: 6 }); // t-001
  importFixtureTake(root, { count: 8 }); // t-002 (selected after import)
  return { repo, root };
};

test("POST approve sets selectedTake through recordClean's If-Match transaction", async () => {
  const { repo, root } = twoTakes("ss-api-approve-ok-");
  const r = await call(
    ctxOf(root, repo),
    "POST",
    "takes/hero/walk/t-001/approve",
    {},
    ifMatch(root),
  );
  assert.equal(r.status, 200);
  assert.equal(r.json.clean.takeId, "t-001");
  assert.equal(readCharacter(root, "hero").actions[0].selectedTake, "t-001");
  assert.equal(r.json.rev, rev(root));
});

test("a stale If-Match rev is a 409 REVISION_CONFLICT, and a missing one is a 400", async () => {
  const { repo, root } = twoTakes("ss-api-approve-conflict-");
  const stale = { "if-match": String(rev(root) - 1) };
  const conflict = await call(
    ctxOf(root, repo),
    "POST",
    "takes/hero/walk/t-001/approve",
    {},
    stale,
  );
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.code, "REVISION_CONFLICT");
  const missing = await call(ctxOf(root, repo), "POST", "takes/hero/walk/t-001/approve", {});
  assert.equal(missing.status, 400);
  assert.equal(missing.json.code, "BAD_FIELD");
});

test("checkRequest is enforced: a bad token and a missing Origin are both refused", async () => {
  const { repo, root } = twoTakes("ss-api-approve-auth-");
  const ctx = ctxOf(root, repo);
  const badToken = await call(
    ctx,
    "POST",
    "takes/hero/walk/t-001/approve",
    {},
    {
      ...ifMatch(root),
      [TOKEN_HEADER]: "nope",
    },
  );
  assert.equal(badToken.status, 403);
  assert.equal(badToken.json.code, "BAD_TOKEN");
  const noOrigin = await call(
    ctx,
    "POST",
    "takes/hero/walk/t-001/approve",
    {},
    {
      ...ifMatch(root),
      origin: undefined,
    },
  );
  assert.equal(noOrigin.status, 403);
  assert.equal(noOrigin.json.code, "BAD_ORIGIN");
});

test("an unknown take is 404, a malformed take id declines, and an unexpected body field is 400", async () => {
  const { repo, root } = twoTakes("ss-api-approve-bad-");
  const ctx = ctxOf(root, repo);
  const unknown = await call(ctx, "POST", "takes/hero/walk/t-009/approve", {}, ifMatch(root));
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.code, "NOT_FOUND");
  // A non-canonical take id is not owned by the route -> the picker's fallthrough 404 (no route).
  assert.equal(
    (await call(ctx, "POST", "takes/hero/walk/t-1/approve", {}, ifMatch(root))).status,
    404,
  );
  const extra = await call(
    ctx,
    "POST",
    "takes/hero/walk/t-001/approve",
    { verdict: "x" },
    ifMatch(root),
  );
  assert.equal(extra.status, 400);
  assert.equal(extra.json.code, "BAD_FIELD");
});

test("GET frames carries every take of the action with the selected one marked (the chips data)", async () => {
  const { repo, root } = twoTakes("ss-api-approve-chips-");
  const r = await call(ctxOf(root, repo), "GET", "frames/hero/walk/t-001");
  assert.equal(r.status, 200);
  assert.equal(r.json.selectedTake, "t-002"); // import auto-selected the latest
  assert.deepEqual(r.json.takes, [
    { takeId: "t-001", current: false },
    { takeId: "t-002", current: true },
  ]);
});
