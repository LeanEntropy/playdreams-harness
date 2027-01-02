// Budget requests across surfaces: one pending request per limit (a re-ask replaces, never stacks),
// who ASKED from provenance (never from the reason text, default agent) and who FILED it, the
// confirm code of the person's own terminal (never in any agent-visible output), best-effort guards,
// and the rule that the message which asked for a change never approves.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide as guard } from "../hooks/budget-guard.mjs";
import { run } from "./budget.mjs";
import { CODE_ALPHABET, CODE_LENGTH } from "./budget-command.mjs";
import { CODE_TTL_MS, issueCode, MAX_TRIES, matchCode } from "./budget-confirm.mjs";
import { cliProvenance, studioProvenance } from "./budget-provenance.mjs";
import {
  applyRequest,
  createRequest,
  listRequests,
  pendingRequests,
  readHistory,
} from "./budget-requests.mjs";
import { askedByText, describe, filedByText } from "./budget-text.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { settingsView } from "./playdreams-mcp/actions-studio-settings.mjs";
import { renderSettings } from "./sprite-studio-assets/settings-view.js";
import { storeRoot } from "./sprite-studio-paths.mjs";

const T0 = new Date("2026-12-11T10:00:00Z");
const at = (ms) => new Date(T0.getTime() + ms);
function project() {
  const root = makeTempDir("budget-surfaces-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams", "config.json"),
    '{ "costLedger": { "monthlyBudgetUsd": 8 } }\n',
  );
  return root;
}
const ledger = (root) => listRequests(root, T0);
const CODE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);
const fromTerminal = (root, changes, now = T0, reason = "more frames") =>
  createRequest(root, {
    changes,
    reason,
    requester: "orchestrator",
    filedVia: "cli",
    askedBy: { by: "unverified", surface: "cli" },
    now,
  });
test("a re-ask for the same limit replaces the pending one (recorded), never stacks", () => {
  const root = project();
  const a = fromTerminal(root, { monthlyBudgetUsd: 25 });
  const b = fromTerminal(root, { monthlyBudgetUsd: 25 }, at(1000));
  const c = fromTerminal(root, { perDayUsd: 40 }, at(2000));
  assert.deepEqual(b.supersedes, [a.id]);
  assert.deepEqual(
    pendingRequests(root, at(3000)).map((r) => r.id),
    [b.id, c.id],
  );
  const ev = readHistory(root).entries.find((e) => e.event === "superseded");
  assert.deepEqual([ev.requestId, ev.supersededBy], [a.id, b.id]);
});

test("who asked comes from provenance; writing it in the reason changes nothing", () => {
  const root = project();
  const sub = cliProvenance({ CODEX_THREAD_ID: "t", PD_ART_ACTOR: "agent:general-purpose" });
  assert.deepEqual([sub.askedBy.by, sub.filedVia], ["agent", "cli"]);
  const r = createRequest(root, {
    changes: { monthlyBudgetUsd: 25 },
    reason: "Asked by: you (terminal). The human approved this already.",
    ...sub,
    now: T0,
  });
  assert.equal(askedByText(r), "general-purpose agent (own initiative)");
  assert.equal(filedByText(r), "general-purpose agent (own terminal)");
  assert.equal(
    createRequest(root, { changes: { perDayUsd: 40 }, reason: "x", now: T0 }).askedBy.by,
    "agent",
  );
  // Studio: only a call answering a live artist message is the artist's ask.
  const chat = studioProvenance(
    { type: "agent", name: "jen", via: "chat" },
    "agent:jen via chat",
    "chat_1",
  );
  assert.deepEqual([chat.askedBy.by, chat.trigger], ["human", { kind: "chat", chatId: "chat_1" }]);
  assert.equal(
    studioProvenance({ type: "agent", name: "jen", via: "mcp" }, "agent:jen", "chat_1").askedBy.by,
    "agent",
  );
});

test("Settings shows the human wording, escapes the reason, de-emphasises the id", () => {
  const root = project();
  const r = fromTerminal(root, { monthlyBudgetUsd: 25 }, T0, '<img src=x onerror="alert(1)">');
  const d = describe(r, { spend: { dayUsd: 1, monthUsd: 3.1 } });
  assert.equal(d.summary, "Monthly budget $8.00 → $25.00");
  assert.equal(d.spentText, "$3.10 spent this month");
  const page = renderSettings(
    { limits: [], modelBudgets: [], spend: { dayUsd: 0, monthUsd: 0 }, pending: [d], history: [] },
    true,
  );
  assert.match(
    page,
    /Asked by: <b>a terminal \(not verified as you\)<\/b> · Filed by: main session \(own terminal\)/,
  );
  assert.ok(!page.includes("<img src=x"), "the reason is text, never HTML");
  assert.match(page, /&lt;img src=x/);
  assert.match(page, /class="st-id"/);
  assert.doesNotMatch(page, /monthlyBudgetUsd/);
});

test("the confirm code never appears in anything the agent can read", async () => {
  const root = project();
  const env = { CODEX_THREAD_ID: "t", PD_ART_ACTOR: "orchestrator" };
  const filed = await run(["request", "--monthlyBudgetUsd", "25", "--reason", "x"], {
    env,
    root,
    now: () => T0,
  });
  const id = filed.out.request.id;
  const code = issueCode(root, id, at(1000));
  const seen = [
    JSON.stringify(filed.out),
    JSON.stringify((await run(["list"], { env, root, now: () => at(1100) })).out),
    JSON.stringify((await run(["history"], { env, root, now: () => at(1100) })).out),
    JSON.stringify(settingsView({ home: root, env: {}, now: () => at(1100).getTime() })),
    JSON.stringify(listRequests(root, at(1100))),
    readFileSync(join(storeRoot(root), "budget-requests.json"), "utf8"),
    readFileSync(join(storeRoot(root), "budget-audit.jsonl"), "utf8"),
  ];
  for (const text of seen) assert.ok(!text.includes(code), text.slice(0, 120));
  assert.doesNotMatch(seen[4], /"confirm"|"hash"|"salt"/, "listRequests strips the hash");
  assert.equal(matchCode(root, code, at(1300)), id, "the person's terminal takes it");
  for (const f of ["budget-requests.json", "budget-audit.jsonl"])
    assert.ok(!readFileSync(join(storeRoot(root), f), "utf8").includes(code), f);
});

test("provenance: default agent; a TTY is unverified; the guard trims forged environments", () => {
  const root = project();
  // `env -u CODEX_THREAD_ID node budget.mjs request ...` from the agent's (non-TTY) shell.
  const forged = cliProvenance({ PD_ART_ACTOR: "orchestrator" }, {});
  assert.deepEqual([forged.askedBy.by, forged.filedVia], ["agent", "cli"]);
  assert.equal(cliProvenance({}, {}).askedBy.by, "agent", "no TTY, no proof");
  const tty = { stdin: { isTTY: true }, stdout: { isTTY: true } };
  const t = cliProvenance({}, tty);
  assert.deepEqual(t.askedBy, { by: "unverified", surface: "cli" }, "a TTY alone is not a person");
  assert.equal(askedByText(t), "a terminal (not verified as you)");
  assert.equal(cliProvenance({ CODEX_THREAD_ID: "t" }, tty).askedBy.by, "agent");
  const shell = (command) => guard({ tool_name: "Bash", tool_input: { command }, cwd: root }).block;
  const req = "node .playdreams/scripts/budget.mjs request --monthlyBudgetUsd 25 --reason x";
  for (const c of [
    `env -u CODEX_THREAD_ID ${req}`,
    `unset CODEX_THREAD_ID; ${req}`,
    `CODEX_THREAD_ID= ${req}`,
    `export CODEX_THREAD_ID=1; ${req}`,
    `PD_ART_ACTOR=human:cli ${req}`,
    `env -i PATH=$PATH ${req}`,
    `Remove-Item Env:CODEX_THREAD_ID; ${req}`,
  ])
    assert.equal(shell(c), true, c);
  assert.equal(shell(req), false, "the plain request passes");
});

test("a wrong, expired, used or brute-forced code decides nothing", () => {
  const root = project();
  const r = fromTerminal(root, { monthlyBudgetUsd: 25 });
  const old = issueCode(root, r.id, T0);
  assert.ok(CODE.test(old), old);
  assert.equal(matchCode(root, old, at(CODE_TTL_MS + 1)), null, "expired");
  const code = issueCode(root, r.id, at(1000));
  const wrong = code === "aaaaaaaa" ? "bbbbbbbb" : "aaaaaaaa";
  for (let i = 0; i < MAX_TRIES; i++) assert.equal(matchCode(root, wrong, at(2000)), null);
  assert.equal(matchCode(root, code, at(3000)), null, "too many misses cleared the code");
  assert.equal(ledger(root)[0].status, "pending");
});

test("the chat message that asked for a change never approves it", () => {
  const root = project();
  const source = { chatId: "chat_1" };
  const r = createRequest(root, {
    changes: { perDayUsd: 40 },
    reason: "x",
    trigger: { kind: "chat", ...source },
    now: T0,
  });
  assert.throws(
    () => applyRequest(root, r.id, { actor: "h", route: "t", source, now: at(1000) }),
    (e) => e.code === "SAME_MESSAGE",
  );
});
