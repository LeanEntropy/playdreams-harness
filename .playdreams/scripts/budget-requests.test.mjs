// Budget requests: an agent files one (budget.mjs request), only a human applies it — the chat
// prompt `approve <code>` with the confirm code only the Settings page shows (prompt-record.mjs,
// budget-confirm.mjs), the studio card (budget-routes.test.mjs) or their own terminal with that code. A request expires, applies once, refuses a stale config, and every applied
// change is audited.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { budgetApproval } from "../hooks/prompt-record.mjs";
import { parseArgs, run } from "./budget.mjs";
import { issueCode } from "./budget-confirm.mjs";
import {
  applyRequest,
  createRequest,
  listRequests,
  REQUEST_TTL_MS,
  readAudit,
} from "./budget-requests.mjs";
import { writeCostLedger } from "./budget-settings.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { spendCaps } from "./spend-limits.mjs";

const T0 = new Date("2026-11-17T10:00:00Z");
function project(ledger = { monthlyBudgetUsd: 10 }) {
  const root = makeTempDir("budget-req-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams", "config.json"),
    `${JSON.stringify({ mode: "cli", costLedger: ledger }, null, 2)}\n`,
  );
  return root;
}
const ledgerOf = (root) =>
  JSON.parse(readFileSync(join(root, ".playdreams", "config.json"), "utf8")).costLedger;
const ask = (root, changes = { monthlyBudgetUsd: 20 }) =>
  createRequest(root, { changes, reason: "a 40-frame batch", requester: "agent:jen", now: T0 });

test("budget.mjs request records a pending raise and says how the human approves it", async () => {
  const root = project();
  const env = { CLAUDECODE: "1", PD_ART_ACTOR: "agent:jen" };
  const argv = ["request", "--monthlyBudgetUsd", "20", "--reason", "need more"];
  const { code, out } = await run(argv, { env, root, now: () => T0 });
  assert.equal(code, 0);
  assert.match(out.request.id, /^bgt_[0-9a-f]{16}$/);
  assert.deepEqual(out.request.from, { monthlyBudgetUsd: { present: true, value: 10 } });
  assert.equal(out.request.requester, "agent:jen");
  assert.match(out.next, /Terminal code/);
  assert.deepEqual(ledgerOf(root), { monthlyBudgetUsd: 10 }, "a request changes nothing");
  assert.deepEqual(parseArgs(["request", "--perDayUsd", "off"]).changes, { perDayUsd: null });
  assert.ok(parseArgs(["request", "--bogus", "1"]).error);
});

test("a first $1 run cap stays pending until the owner approves the code", async () => {
  const root = project({});
  let request;
  assert.doesNotThrow(() => {
    request = createRequest(root, { changes: { perRunUsd: 1 }, reason: "x", now: T0 });
  });
  assert.equal(request.state, "pending");
  assert.deepEqual(ledgerOf(root), {});
  assert.equal(spendCaps(root, {}).configCode, "BUDGET_NOT_SET");
  const code = issueCode(root, request.id, T0);
  const result = await budgetApproval(
    { hook_event_name: "UserPromptSubmit", prompt: `approve ${code}` },
    { env: { CLAUDE_PROJECT_DIR: root }, now: T0, login: null, session: () => null },
  );
  assert.equal(result.ok, true, result.message);
  assert.equal(spendCaps(root, {}).configCode, undefined);
  assert.deepEqual(ledgerOf(root), { perRunUsd: 1 });
});

test("a lower, or no reason, is not a request", () => {
  const root = project();
  assert.throws(() => ask(root, { monthlyBudgetUsd: 5 }), /NOT_A_RAISE|lower/);
  assert.throws(
    () => createRequest(root, { changes: { monthlyBudgetUsd: 20 }, reason: " ", now: T0 }),
    (e) => e.code === "NO_REASON",
  );
});

test("`approve <code>` typed in the chat applies it once, audited as the human; the id alone is refused", async () => {
  const root = project();
  const r = ask(root);
  const env = { CLAUDE_PROJECT_DIR: root };
  const top = () => null; // an interactive top-level session (budget-session.mjs)
  const prompt = (p) => ({ hook_event_name: "UserPromptSubmit", prompt: p });
  const byId = await budgetApproval(prompt(`approve budget ${r.id}`), {
    env,
    now: T0,
    session: top,
  });
  assert.equal(byId.ok, false);
  assert.match(byId.message, /needs the confirm code/);
  assert.deepEqual(ledgerOf(root), { monthlyBudgetUsd: 10 });
  const code = issueCode(root, r.id, T0);
  const payload = prompt(`approve ${code}`);
  const first = await budgetApproval(payload, { env, now: T0, login: "octo-cat", session: top });
  assert.equal(first.ok, true, first.message);
  assert.equal(first.code, true, "the hook blocks a code prompt");
  assert.deepEqual(ledgerOf(root), { monthlyBudgetUsd: 20 });
  const [line] = readAudit(root);
  assert.deepEqual(
    { key: line.key, from: line.from, to: line.to, actor: line.actor, route: line.route },
    { key: "monthlyBudgetUsd", from: 10, to: 20, actor: "github:octo-cat", route: "claude-chat" },
  );
  assert.equal(line.requestId, r.id);
  const again = await budgetApproval(payload, { env, now: T0, login: null, session: top });
  assert.equal(again.ok, false);
  assert.match(again.message, /matches no waiting request/, "a code is single-use");
  assert.equal(readAudit(root).length, 1, "applied once");
  assert.equal(await budgetApproval({ prompt: `please approve budget ${r.id}` }, { env }), null);
});

test("an expired request is refused and changes nothing", () => {
  const root = project();
  const r = ask(root);
  const late = new Date(T0.getTime() + REQUEST_TTL_MS + 1);
  assert.equal(listRequests(root, late)[0].status, "expired");
  assert.throws(
    () => applyRequest(root, r.id, { actor: "human", route: "test", now: late }),
    (e) => e.code === "REQUEST_EXPIRED",
  );
  assert.deepEqual(ledgerOf(root), { monthlyBudgetUsd: 10 });
});

test("a stale request (the config moved since it was asked) is refused", () => {
  const root = project();
  const r = ask(root);
  writeCostLedger(root, { monthlyBudgetUsd: 8 });
  assert.throws(
    () => applyRequest(root, r.id, { actor: "human", route: "test", now: T0 }),
    (e) => e.code === "STALE",
  );
  assert.deepEqual(ledgerOf(root), { monthlyBudgetUsd: 8 });
  assert.equal(listRequests(root, T0)[0].status, "pending", "still decidable after a re-ask");
});

test("budget.mjs apply refuses an agent's process (no TTY, agent markers)", async () => {
  const root = project();
  const r = ask(root);
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const env = { CLAUDECODE: "1" };
  const { code, out } = await run(["apply", "--request", r.id], { env, root, stdin, stdout });
  assert.equal(code, 1);
  assert.equal(out.code, "NOT_HUMAN");
  assert.deepEqual(ledgerOf(root), { monthlyBudgetUsd: 10 });
});

test("budget.mjs apply from a human terminal needs the confirm code typed", async () => {
  const root = project();
  const r = ask(root);
  const tty = () => Object.assign(new PassThrough(), { isTTY: true });
  const go = async (typed) => {
    const stdin = tty();
    const stdout = tty();
    const p = run(["apply", "--request", r.id], {
      env: {},
      root,
      stdin,
      stdout,
      now: () => T0,
      login: null,
    });
    stdin.end(`${typed}\n`);
    return p;
  };
  assert.equal((await go(r.id)).out.code, "NOT_CONFIRMED", "the id is not the code");
  assert.deepEqual(ledgerOf(root), { monthlyBudgetUsd: 10 });
  const ok = await go(issueCode(root, r.id, T0));
  assert.equal(ok.code, 0, JSON.stringify(ok.out));
  assert.deepEqual(ledgerOf(root), { monthlyBudgetUsd: 20 });
  assert.equal(readAudit(root)[0].actor, "human:cli");
});
