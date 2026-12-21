// budget — the spend limits (costLedger in .playdreams/config.json) from the terminal.
//   node .playdreams/scripts/budget.mjs show
//   node .playdreams/scripts/budget.mjs request --monthlyBudgetUsd 20 --reason "<why>"   (an agent asks)
//   node .playdreams/scripts/budget.mjs request --model gpt-image-2.5-flare=8 --reason "<why>"
//   node .playdreams/scripts/budget.mjs list                                              (pending requests)
//   node .playdreams/scripts/budget.mjs history [--limit 50]          (changes + request outcomes)
//   node .playdreams/scripts/budget.mjs apply --request bgt_<16 hex>                      (the human, own terminal)
// An agent never raises a limit itself (hooks/budget-guard.mjs). It files a request; the human
// approves (or declines / deletes) it on the studio card (chat or Settings page), by typing
// `approve <code>` in the Claude Code chat (hooks/prompt-record.mjs) with the confirm code only the
// Settings page shows (budget-confirm.mjs), or with `apply` in their own terminal (a TTY, no agent
// markers) typing that same code. No output here ever carries a code.
// Request flags take a dollar amount or `off`. Exit 0 ok, 1 refused.
import "./lib/script-run.mjs";
import { createInterface } from "node:readline";
import { notHumanTerminal } from "./art-gen-consent.mjs";
import { matchCode } from "./budget-confirm.mjs";
import { cliProvenance } from "./budget-provenance.mjs";
import {
  applyRequest,
  changeText,
  createRequest,
  expireStale,
  pendingRequests,
  readHistory,
} from "./budget-requests.mjs";
import {
  BUDGET_KEYS,
  describeLimits,
  describeModelBudgets,
  spendToDate,
} from "./budget-settings.mjs";
import { askedByText, changeSummary, describe } from "./budget-text.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { humanActorId, ownerLogin } from "./lib/human-identity.mjs";
import { modelLimitKey, modelOfKey } from "./model-budget.mjs";
import { catalogueModels } from "./model-budget-catalogue.mjs";
import { projectRoot } from "./playdreams-mcp/config.mjs";
import { report, verdict } from "./verdict.mjs";

export const SUBCOMMANDS = Object.freeze({
  show: "the four limits and every model's monthly cap, where each value comes from, and spend so far",
  request:
    "ask the human for a looser limit (--<key> <usd|off> ... or --model <model id>=<usd> ... --reason <text>)",
  list: "pending budget requests",
  history: "the budget history, newest first: changes and request outcomes (--limit <n>)",
  apply: "apply a pending request from your own terminal (--request <id>, then its confirm code)",
});
export const USAGE = `usage: budget.mjs <${Object.keys(SUBCOMMANDS).join("|")}> [--<flag> <value> ...]; limit keys: ${BUDGET_KEYS.join(", ")}`;
const refused = (code, error) => ({ ok: false, status: "refused", code, error });

/** argv -> { cmd, changes?, reason?, request? } | { error }. */
export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (!SUBCOMMANDS[cmd]) return { error: USAGE };
  const out = { cmd, changes: {} };
  for (let i = 0; i < rest.length; i++) {
    const m = /^--([A-Za-z]+)(?:=(.*))?$/.exec(rest[i]);
    if (!m) return { error: `${USAGE} (unexpected "${rest[i]}")` };
    const v = m[2] ?? rest[++i];
    if (v === undefined) return { error: `${USAGE} (--${m[1]} needs a value)` };
    if (m[1] === "reason") out.reason = v;
    else if (m[1] === "request") out.request = v;
    else if (m[1] === "limit" && cmd === "history") out.limit = Number(v);
    else if (BUDGET_KEYS.includes(m[1]) && cmd === "request")
      out.changes[m[1]] = v === "off" ? null : Number(v);
    else if (m[1] === "model" && cmd === "request") {
      // --model <model id>=<usd>: that model's monthly cap (perModelMonthlyUsd.<id>; never off).
      const [, id, amount] = /^(.+)=([^=]*)$/.exec(v) ?? [];
      if (!modelOfKey(modelLimitKey(id ?? "")))
        return { error: `${USAGE} (--model needs <model id>=<usd>, got "${v}")` };
      out.changes[modelLimitKey(id)] = amount === "off" ? null : Number(amount);
    } else return { error: `${USAGE} (unknown flag --${m[1]})` };
  }
  return out;
}

export const approveHint = (id) =>
  `Tell the human the exact change above and ask them to decide it. They click Approve (or Decline / Delete) on its card in the studio chat or the Settings page, or click Terminal code there and type \`approve <code>\` in this chat. Request ${id}. You never see the code and never apply it yourself; the message that asked for it never counts as the approval.`;

function askLine(stdin, stdout, q) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: stdin, output: stdout, terminal: false });
    let done = false;
    rl.once("close", () => done || resolve(null));
    rl.question(q, (a) => {
      done = true;
      rl.close();
      resolve(a);
    });
  });
}

/** run(argv, { env, root, stdin, stdout, now, login }) -> { code, out }. */
export async function run(argv, o = {}) {
  const { env = process.env, root = projectRoot(env) } = o;
  const { stdin = process.stdin, stdout = process.stdout, now = () => new Date() } = o;
  const p = parseArgs(argv);
  if (p.error) return { code: 1, out: refused("BAD_ARGS", p.error) };
  try {
    if (p.cmd === "show")
      return {
        code: 0,
        out: {
          ok: true,
          limits: describeLimits(root, env),
          modelBudgets: describeModelBudgets(root, env, catalogueModels(), now()),
          spend: spendToDate(root, now()),
        },
      };
    if (p.cmd === "list" || p.cmd === "history") expireStale(root, now());
    const ctx = () => ({ spend: spendToDate(root, now()) });
    if (p.cmd === "list") {
      const pending = pendingRequests(root, now()).map((r) => describe(r, ctx()));
      return { code: 0, out: { ok: true, pending } };
    }
    if (p.cmd === "history") {
      const h = readHistory(root, { limit: p.limit });
      const entries = h.entries.map((e) => describe(e, ctx()));
      return { code: 0, out: { ok: true, entries, total: h.total } };
    }
    if (p.cmd === "request") {
      const r = createRequest(root, {
        changes: p.changes,
        reason: p.reason,
        ...cliProvenance(env, root, { stdin, stdout }),
        now: now(),
      });
      const shown = { ...r, summary: changeSummary(r), askedBy: askedByText(r) };
      return { code: 0, out: { ok: true, request: shown, next: approveHint(r.id) } };
    }
    const why = notHumanTerminal({ env, stdin, stdout });
    if (why)
      return {
        code: 1,
        out: refused(
          "NOT_HUMAN",
          `budget apply is the human's own terminal approval, and ${why}. ${approveHint(p.request ?? "<id>")}`,
        ),
      };
    const r = pendingRequests(root, now()).find((x) => x.id === p.request);
    if (!r) return { code: 1, out: refused("UNKNOWN_REQUEST", `no pending request ${p.request}`) };
    stdout.write(`${r.id}: ${changeText(r)} — asked by ${r.requester}: ${r.reason}\n`);
    const typed = await askLine(
      stdin,
      stdout,
      "Type the confirm code (studio Settings page, Terminal code) to apply this change: ",
    );
    if (matchCode(root, String(typed ?? "").trim(), now()) !== r.id)
      return {
        code: 1,
        out: refused("NOT_CONFIRMED", "the code did not match this request: nothing changed"),
      };
    const login = o.login !== undefined ? o.login : ownerLogin();
    const res = applyRequest(root, r.id, {
      actor: humanActorId(login, "human:cli"),
      route: "terminal",
      now: now(),
    });
    return { code: 0, out: { ok: true, ...res } };
  } catch (e) {
    return { code: 1, out: refused(e?.code ?? "FAILED", String(e?.message ?? e)) };
  }
}

if (isEntrypoint(import.meta.url))
  run(process.argv.slice(2)).then(({ code, out }) => {
    console.log(JSON.stringify(out, null, 2));
    // Through the verdict contract; the line goes to stderr, stdout stays the JSON.
    const v =
      code === 0
        ? verdict({
            status: "pass",
            checked: 1,
            of: 1,
            unit: "budget command(s)",
            subject: process.argv[2],
          })
        : verdict({
            status: "fail",
            reason: `${out?.code ?? "FAILED"}: ${out?.error ?? "refused"}`,
          });
    process.exitCode = report("budget", v, {
      log: (t) => console.error(t),
      error: (t) => console.error(t),
    });
  });
