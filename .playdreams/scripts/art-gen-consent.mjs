// Who may let an art-gen job spend, and on whose word. Three answers, never the caller's own:
//   - the rule (spend-limits approvalNeeded): at or below the threshold, or within an owner-set
//     daily limit, a job needs no ask; reserve() still enforces every cap and the same rule;
//   - the human's yes on a durable spend approval (spend-approvals.mjs): typed in the chat as
//     `approve spend <id>` (the UserPromptSubmit hook) or clicked on the studio card;
//   - a PROVEN human terminal's --approve-usd: stdin and stdout are TTYs, no agent env marker is
//     set, PD_ART_ACTOR is unset or human:cli, and the person types the quoted amount back.
// An agent can set env vars and wrap commands, so the env alone is never proof; art-bypass-gate
// denies an agent's --approve-usd as a second, independent layer.
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { actorFromEnv } from "./art-registry-record-build.mjs";
import { approvalDigest, operationArgs } from "./playdreams-mcp/approvals.mjs";
import { approvePhrase, checkSpendApproval, createSpendApproval } from "./spend-approvals.mjs";
import { approvalNeeded } from "./spend-limits.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";

const refused = (code, error) => ({ status: "refused", code, error });
export const usdText = (usd) => usd.toFixed(4);

/** Env variables any one of which marks an agent-run process (exact names, or a name prefix). */
export const AGENT_ENV_MARKERS = Object.freeze([
  { name: "CLAUDECODE" },
  { prefix: "CLAUDE_CODE_" }, // CLAUDE_CODE_SESSION_ID, CLAUDE_CODE_ENTRYPOINT, ...
  { prefix: "CODEX_" },
]);

/** The agent markers present in `env` (PD_ART_ACTOR other than human:cli counts as one). */
export function agentMarkers(env = {}) {
  const found = Object.keys(env).filter(
    (k) =>
      env[k] !== undefined &&
      AGENT_ENV_MARKERS.some((m) => (m.name ? k === m.name : k.startsWith(m.prefix))),
  );
  const actor = String(env.PD_ART_ACTOR ?? "").trim();
  if (actor && actor.toLowerCase() !== "human:cli") found.push("PD_ART_ACTOR");
  return found;
}

/** Why this process is not a proven human terminal, or null when it is. */
export function notHumanTerminal({ env, stdin, stdout }) {
  if (!stdin?.isTTY || !stdout?.isTTY) return "stdin and stdout are not both a terminal";
  const markers = agentMarkers(env);
  if (markers.length) return `agent markers are set (${markers.join(", ")})`;
  const a = actorFromEnv(env);
  return a.type === "human" && a.name === "cli" ? null : `the actor is ${a.type}:${a.name ?? ""}`;
}

/** One line read from the TTY (null when the stream ends first). */
function askLine(stdin, stdout, question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: stdin, output: stdout, terminal: false });
    let answered = false;
    rl.once("close", () => answered || resolve(null));
    rl.question(question, (a) => {
      answered = true;
      rl.close();
      resolve(a);
    });
  });
}

const quoteOf = (entry, name, args, deps) =>
  entry.quote(operationArgs(name, args, entry.schema), deps);
const noConfirm = async () => refused("NO_CONFIRM", "art-gen never confirms a destructive action");

/**
 * The human terminal's own approval: the job's quote (after resolve) at or below --approve-usd,
 * and the person types that quoted amount back at the TTY prompt. Never raises a cap.
 */
export function humanApproval(approveUsd, { stdin, stdout }) {
  return {
    async check({ entry, name, args, meta = {}, deps }) {
      const q = await quoteOf(entry, name, args, deps);
      if (!Number.isFinite(q?.usd) || q.usd > approveUsd)
        return refused(
          "ABOVE_APPROVAL",
          `the quote $${q?.usd} is above --approve-usd ${approveUsd}`,
        );
      const amount = usdText(q.usd);
      stdout.write(
        `${name}: ${q.model ?? "model?"} x${q.count ?? "?"} = $${amount}` +
          `${meta.planDigest ? ` (plan ${meta.planDigest.slice(0, 12)})` : ""}\n`,
      );
      const typed = await askLine(stdin, stdout, `Type ${amount} to approve this spend: `);
      if (
        String(typed ?? "")
          .trim()
          .replace(/^\$/, "") !== amount
      )
        return refused("SELF_APPROVAL", "the typed amount did not match the quote: nothing spent");
      return {
        status: "approved",
        via: "human-cli",
        requestId: `cli_${randomBytes(12).toString("hex")}`,
      };
    },
    confirm: noConfirm,
  };
}

/** Today's spend counted against the caps (charged + held), from the studio store's ledger. */
export function daySpendUsd(store, now = new Date()) {
  const day = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
  return replayLedger(readEvents(store, { since: day })).totalAgainstCap ?? 0;
}

/** The ask a job above the line returns: the id, the chat phrase, and what to tell the human. */
export function askFor(r, usd, why) {
  const line =
    why === "daily"
      ? "today's spend would pass the daily limit"
      : "it is above the approval threshold";
  return {
    status: "needs_confirmation",
    requestId: r.id,
    quote: r.quote,
    expiresAt: r.expiresAt,
    approve: approvePhrase(r.id),
    error:
      `this job's quote $${usdText(Number(usd) || 0)} needs the human's approval (${line}). Nothing ` +
      `was recorded or spent. Ask the human to type \`${approvePhrase(r.id)}\` in this chat, or to ` +
      "click Approve on its studio card if the studio is open. Then retry with the same arguments " +
      `plus approval_request ${r.id} (art-gen: --approval-request ${r.id}). Never pass --approve-usd yourself.`,
  };
}

/**
 * The ONE paid check over the durable record, headless and on the studio host alike: a config error
 * refuses; a retry is checked against its record (spend-approvals checkSpendApproval; reserve()
 * consumes it with the first reservation); a job the rule lets through (approvalNeeded) runs as
 * "within-threshold"; any other files a durable approval and returns the ask. `onAsk(record)` lets
 * the host push the card. `unpriced` "refuse" (headless) or "ask" (the studio).
 */
export async function durableCheck(o, caps, { onAsk = () => {}, unpriced = "refuse" } = {}) {
  const { entry, name, args, meta = {}, deps } = o;
  if (caps?.configError)
    return refused(caps.configCode ?? "BUDGET_CONFIG_INVALID", caps.configError);
  const store = deps?.studio?.root;
  if (!store) return refused("NO_STUDIO", "the studio store is not mounted");
  const q = await quoteOf(entry, name, args, deps);
  const declared = Boolean(q?.declaredPrice || args?.allowUnpricedSpend !== undefined);
  if (declared && unpriced === "refuse") return refused("APPROVAL_REQUIRED", unpricedText(q?.usd));
  const planDigest = meta.planDigest ?? null;
  const digest = approvalDigest(name, operationArgs(name, args, entry.schema), planDigest);
  if (typeof meta.approvalRequest === "string" && meta.approvalRequest)
    return checkSpendApproval(store, meta.approvalRequest, {
      name,
      digest,
      planDigest,
      quoteUsd: q?.usd,
    });
  const why = declared ? "threshold" : approvalNeeded(caps, q?.usd, daySpendUsd(store));
  if (why === "config") return refused("BUDGET_CONFIG_INVALID", "the job has no usable quote");
  if (!why)
    return {
      status: "approved",
      via: "within-threshold",
      requestId: `hl_${randomBytes(12).toString("hex")}`,
    };
  const r = createSpendApproval(store, { name, digest, planDigest, quote: q, reason: why });
  onAsk(r);
  return askFor(r, q?.usd, why);
}

/**
 * reserve() refused APPROVAL_REQUIRED under its lock (another job took the daily remainder after
 * this one's check, sol review #9): file the durable approval for this same request and return the
 * ask, so the human has an id to approve.
 */
export async function reaskDurable(o, { onAsk = () => {} } = {}) {
  const { entry, name, args, meta = {}, deps } = o;
  const q = await quoteOf(entry, name, args, deps);
  const planDigest = meta.planDigest ?? null;
  const digest = approvalDigest(name, operationArgs(name, args, entry.schema), planDigest);
  const r = createSpendApproval(deps.studio.root, {
    name,
    digest,
    planDigest,
    quote: q,
    reason: "daily",
  });
  onAsk(r);
  return askFor(r, q?.usd, "daily");
}

/** The headless approver (no studio needed): durableCheck, and the locked re-ask. */
export function spendGate(caps) {
  return {
    check: (o) => durableCheck(o, caps),
    reask: (o) => reaskDurable(o),
    confirm: noConfirm,
  };
}

/** The refusal for a job that carries a declared price: always a human's call. */
export const unpricedText = (usd) =>
  "this job carries --allow-unpriced-spend, a price the catalogue cannot check, so it always " +
  "needs the human's approval, whatever the threshold. Nothing was recorded or spent. Ask the " +
  "human to run this same command in their own terminal with --approve-usd " +
  `${usdText(Number(usd) || 0)}. Never pass --approve-usd yourself.`;
