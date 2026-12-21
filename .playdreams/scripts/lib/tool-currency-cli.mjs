// tool-currency-cli — `plan <id>`, `apply <plan-id>` and `recover`: the transactional half of
// tool-currency.mjs (the read-only commands stay there). The harness recommends; the user decides:
// `plan` pins an exact version + integrity and saves it; `apply` installs exactly that plan under
// the update lock and a journal; `recover` resumes or rolls back what a crash left.
import { isDevRepo } from "../../hooks/session-repo-checks.mjs";
import { osName } from "../tool-compat.mjs";
import { matchItems } from "../tool-currency-alerts.mjs";
import { toolById } from "../tool-registry.mjs";
import { applyGlobal, recoverGlobal } from "./tool-apply-global.mjs";
import { applyNpm, recoverNpm, settleNpm } from "./tool-apply-npm.mjs";
import { applyUnity, recoverUnity } from "./tool-apply-unity.mjs";
import { applyWeb, recoverWeb } from "./tool-apply-web.mjs";
import { APPLY_CLASSES, loadPlan, resolvePlan, savePlan } from "./tool-plan.mjs";
import { createTxn, interruptedTxns, listTxns, withLockAsync } from "./tool-txn.mjs";

export const DEV_REPO_FLAG = "--allow-dev-repo";

const kind = (p) =>
  p.class === "upm" ? "unity" : p.class === "web-dep" ? "web" : p.global ? "global" : "npm";
const APPLY = { npm: applyNpm, global: applyGlobal, web: applyWeb, unity: applyUnity };
const RECOVER = { npm: recoverNpm, global: recoverGlobal, web: recoverWeb, unity: recoverUnity };
const jKind = (j) =>
  j.class === "upm" ? "unity" : j.class === "web-dep" ? "web" : j.global ? "global" : "npm";

/** The exact pin lines `plan` and `apply` print. */
export function pinLines(p) {
  const out = [
    `  plan:        ${p.id} (expires ${p.expiresAt})`,
    `  exact:       ${p.pkg}@${p.version} (from ${p.from})`,
    `  integrity:   ${p.integrity ?? `none published${p.shasum ? ` (shasum ${p.shasum})` : ""}`}`,
    `  published:   ${p.publishedAt ?? "unknown"}`,
  ];
  if (p.cli)
    out.push(
      `  paired CLI:  ${p.cli.pkg}@${p.cli.version} (integrity ${p.cli.integrity ?? "none"}, published ${p.cli.publishedAt ?? "unknown"})`,
    );
  return out;
}

/**
 * `plan <id>` for the classes apply can install: pin each matching item and save a plan.
 * Returns { lines, saved: [plan], errors: [string] }.
 */
export async function pinPlans(root, snap, id, { fetchFn, now = Date.now() } = {}) {
  const lines = [];
  const saved = [];
  const errors = [];
  for (const i of matchItems(snap, id)) {
    if (i.noOffer || !APPLY_CLASSES.has(classOf(i))) continue;
    const r = await resolvePlan(root, i, { fetchFn, now, os: snap.os });
    if (r.current) continue;
    if (r.error) {
      errors.push(`${i.key}: ${r.error}`);
      lines.push(`  no plan saved for ${i.key}: ${r.error}`);
      continue;
    }
    const p = savePlan(root, r.plan, { now });
    saved.push(p);
    lines.push(`${p.name}${p.where ? ` (${p.where})` : ""}: pinned`, ...pinLines(p));
    lines.push(`  to apply exactly this: node .playdreams/scripts/tool-currency.mjs apply ${p.id}`);
  }
  return { lines, saved, errors };
}
const classOf = (i) => toolById(i.id)?.class;

function outcomeLines(j) {
  const out = [
    `[tools] ${j.tool} ${j.from ?? "?"} → ${j.to}: ${j.outcome}${j.reason ? ` — ${j.reason}` : ""}`,
  ];
  if (j.outcome === "pending-restart")
    out.push(
      "  Restart Claude Code: the MCP server keeps running the previous version until then.",
    );
  if (j.outcome === "pending-verify")
    out.push(
      "  Open the Unity project in the editor, then run: node .playdreams/scripts/tool-currency.mjs recover",
    );
  if (j.outcome === "rollback-failed") {
    out.push("  The rollback did not complete. Restore by hand:");
    for (const [n, s] of (j.manual ?? []).entries()) out.push(`    ${n + 1}. ${s}`);
  }
  return out;
}
const codeOf = (j) => (["kept", "pending-restart", "pending-verify"].includes(j?.outcome) ? 0 : 1);

/** `apply <plan-id>`. Returns the exit code. */
export async function applyCommand(
  root,
  planId,
  { args = [], print = console.log, now = Date.now(), ...opts } = {},
) {
  const { plan, error } = loadPlan(root, planId, { now });
  if (error) {
    print(`[tools] apply refused: ${error}`);
    return 1;
  }
  if (!plan.global && isDevRepo(root) && !args.includes(DEV_REPO_FLAG)) {
    print(
      `[tools] apply refused: this is the harness dev repo. Here .playdreams/mcp-external/ and the web templates are the SHIPPED SEED every new project copies, so an update would silently change what ships. Change the seed deliberately (edit package.json + lock and commit it), or pass ${DEV_REPO_FLAG} to update this checkout anyway.`,
    );
    return 1;
  }
  for (const l of [
    `[tools] applying ${plan.name}${plan.where ? ` (${plan.where})` : ""}`,
    ...pinLines(plan),
  ])
    print(l);
  const r = await withLockAsync(root, "tool-currency-apply", async () => {
    const open = [
      ...interruptedTxns(root),
      ...listTxns(root).filter((t) => t.outcome === "pending-verify"),
    ];
    if (open.length)
      return {
        refused: `the ${open[0].outcome ?? "interrupted"} update of ${open[0].tool} must be recovered first: tool-currency.mjs recover`,
      };
    const j = createTxn(root, plan, { now });
    return APPLY[kind(plan)](root, plan, j, { os: osName(), ...opts });
  });
  if (r?.locked) {
    print(
      `[tools] another tool update holds the update lock (${r.locked?.holder ?? "?"}, pid ${r.locked?.pid ?? "?"}).`,
    );
    return 1;
  }
  if (r?.refused) {
    print(`[tools] apply refused: ${r.refused}`);
    return 1;
  }
  for (const l of outcomeLines(r)) print(l);
  return codeOf(r);
}

/** `recover`: resume or roll back every interrupted journal; resume a pending-verify Unity update. */
export async function recoverCommand(root, { print = console.log, ...opts } = {}) {
  const r = await withLockAsync(root, "tool-currency-recover", async () => {
    const out = [];
    for (const j of listTxns(root)) {
      if (j.outcome && j.outcome !== "pending-verify") continue;
      if (j.superseded) continue;
      out.push(await RECOVER[jKind(j)](root, j, opts));
    }
    return out;
  });
  if (r?.locked) {
    print(`[tools] another tool update holds the update lock (${r.locked?.holder ?? "?"}).`);
    return 1;
  }
  if (!r.length) {
    print("[tools] nothing to recover.");
    return 0;
  }
  for (const j of r) for (const l of outcomeLines(j)) print(l);
  return r.every((j) => codeOf(j) === 0) ? 0 : 1;
}

/** pending-restart journals become kept once their launcher start is recorded. File reads only. */
export function settleAll(root) {
  for (const j of listTxns(root))
    if (j.outcome === "pending-restart" && !j.superseded)
      try {
        settleNpm(root, j);
      } catch {
        /* advisory */
      }
}
