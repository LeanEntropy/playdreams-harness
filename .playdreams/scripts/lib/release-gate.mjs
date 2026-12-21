// release-gate — what every uploader asks before it sends anything: is there a genuine, unspent,
// typed approval (lib/release-approval.mjs) for the manifest of exactly this operation
// (lib/release-manifest.mjs)? It also owns the approval lifecycle rows, appended to the approval
// store by tool code only:
//   consumed   — written (with an exclusive claim file) BEFORE the spawn: one idempotency key, one
//                attempt, never two, even for two uploads racing on the same approval.
//   outcome    — after the spawn: exit 0 is "landed"; anything else, or no outcome row at all (a crash
//                mid-push), is "unknown": the store may or may not hold the change.
//   reconciled — `store-deploy.mjs reconcile` records what the store was seen to hold.
// An unknown outcome blocks every later attempt for that manifest until it is reconciled, and a
// landed one blocks a replay. A retry after "absent" needs a NEW typed approval (a new key).
//
// CI: a GitHub Actions run started by workflow_dispatch, whose job runs in a PROTECTED GitHub
// Environment (required reviewers, declared by the release workflow template), IS the person's
// approval: the reviewer's click in GitHub. Its run id + attempt is the idempotency key. It fails
// closed unless GITHUB_RUN_ID, GITHUB_ACTOR and PLAYDREAMS_RELEASE_ENVIRONMENT (naming one of
// PROTECTED_RELEASE_ENVIRONMENTS) are all present. These are plain environment variables: release-guard
// denies a tool call that sets them or dispatches/re-runs a workflow, and env-layers never takes them
// from a .env file — but nothing local can prove a process really runs inside GitHub Actions.
import nodeFs from "node:fs";
import path from "node:path";
import { STATE_DIR } from "../paths.mjs";
import {
  appendApprovalRow,
  approvalPhrase,
  judgeTokens,
  readApprovalRows,
} from "./release-approval.mjs";

export const CLAIMS_REL = `${STATE_DIR}/release-claims`;
const reconcileCmd = (id) =>
  `node .playdreams/scripts/store-deploy.mjs reconcile --manifest ${id} [--observed landed|absent]`;

// The GitHub Environment the release workflow template's job runs in (engines/godot/ci/
// ios-listing.yml.tmpl `environment:`), configured with required reviewers. Its name reaches the job
// as RELEASE_ENVIRONMENT_VAR (GitHub exposes no environment-name variable of its own).
export const RELEASE_ENVIRONMENT_VAR = "PLAYDREAMS_RELEASE_ENVIRONMENT";
export const PROTECTED_RELEASE_ENVIRONMENTS = Object.freeze(["store-release"]);
// Every variable the CI approval reads: release-guard denies setting any of them.
export const CI_APPROVAL_VARS = Object.freeze([
  "GITHUB_ACTIONS",
  "GITHUB_EVENT_NAME",
  "GITHUB_RUN_ID",
  "GITHUB_RUN_ATTEMPT",
  "GITHUB_ACTOR",
  RELEASE_ENVIRONMENT_VAR,
]);

/** Why a workflow_dispatch run is NOT accepted as the approval (null when it is, or is no CI run). */
export function ciDispatchDefect(env = process.env) {
  if (env.GITHUB_ACTIONS !== "true" || env.GITHUB_EVENT_NAME !== "workflow_dispatch") return null;
  if (!/^\d+$/.test(String(env.GITHUB_RUN_ID ?? ""))) return "GITHUB_RUN_ID is missing";
  if (!String(env.GITHUB_ACTOR ?? "").trim()) return "GITHUB_ACTOR is missing";
  if (!PROTECTED_RELEASE_ENVIRONMENTS.includes(String(env[RELEASE_ENVIRONMENT_VAR] ?? "")))
    return `the job does not run in the protected GitHub Environment (${RELEASE_ENVIRONMENT_VAR} must be one of ${PROTECTED_RELEASE_ENVIRONMENTS.join(", ")})`;
  return null;
}

/** A CI run the person started by hand and a reviewer let into the protected environment, or null. */
export function ciDispatch(env = process.env) {
  if (env.GITHUB_ACTIONS !== "true" || env.GITHUB_EVENT_NAME !== "workflow_dispatch") return null;
  if (ciDispatchDefect(env)) return null;
  const attempt = /^\d+$/.test(String(env.GITHUB_RUN_ATTEMPT ?? "")) ? env.GITHUB_RUN_ATTEMPT : "1";
  return {
    route: "ci-dispatch",
    key: `gh-${env.GITHUB_RUN_ID}-${attempt}`,
    actor: `github:${String(env.GITHUB_ACTOR).trim()}`,
    environment: env[RELEASE_ENVIRONMENT_VAR],
  };
}

/** Each consumed key of a manifest with its effective outcome: landed | absent | unknown. */
export function attempts(rows, manifestId) {
  const mine = rows.filter((r) => r?.manifestId === manifestId);
  const last = (kind, key) => mine.filter((r) => r.kind === kind && r.key === key).pop();
  return mine
    .filter((r) => r.kind === "consumed")
    .map((c) => {
      const rec = last("reconciled", c.key);
      const out = last("outcome", c.key);
      return { key: c.key, at: c.at, state: rec?.observed ?? out?.outcome ?? "unknown" };
    });
}

/**
 * May an upload of `manifestId` run now? → { ok: true, token } | { ok: false, status, reason, next }.
 * Reads only.
 */
export function releaseGate(root, manifestId, { now = new Date(), env = {}, fs = nodeFs } = {}) {
  const rows = readApprovalRows(root, fs);
  const tried = attempts(rows, manifestId);
  const landed = tried.find((a) => a.state === "landed");
  if (landed)
    return {
      ok: false,
      status: "already_landed",
      reason: `${manifestId} already landed (approval key ${landed.key}); a replay is refused`,
      next: "nothing to send — check the store, or build a new version for a new release",
    };
  const unknown = tried.find((a) => a.state === "unknown");
  if (unknown)
    return {
      ok: false,
      status: "outcome_unknown",
      reason: `the last attempt at ${manifestId} (key ${unknown.key}) has no known outcome`,
      next: `reconcile it against the store before any retry: ${reconcileCmd(manifestId)}`,
    };
  const ci = ciDispatch(env);
  if (ci) return { ok: true, token: { manifestId, ...ci } };
  const ciDefect = ciDispatchDefect(env);
  if (ciDefect)
    return {
      ok: false,
      status: "ci_unprotected",
      reason: `this workflow_dispatch run is not a release approval: ${ciDefect}`,
      next: `run the job in the protected GitHub Environment (\`environment: ${PROTECTED_RELEASE_ENVIRONMENTS[0]}\`, required reviewers) as the release workflow template does`,
    };
  const spent = new Set(tried.map((a) => a.key));
  const judged = judgeTokens(root, manifestId, { now, fs, rows });
  const live = judged.filter((j) => !j.defect && !spent.has(j.row.key)).pop();
  if (live) return { ok: true, token: live.row };
  const ask = `ask the person to type exactly \`${approvalPhrase(manifestId)}\` in the chat, then re-run this command`;
  if (judged.some((j) => !j.defect))
    return {
      ok: false,
      status: "approval_used",
      reason: `the approval for ${manifestId} was already spent on an attempt (one key per approval)`,
      next: ask,
    };
  const why = judged.length ? ` (${judged[judged.length - 1].defect})` : "";
  return {
    ok: false,
    status: "approval_required",
    reason: `no valid typed approval for ${manifestId}${why}`,
    next: ask,
    phrase: approvalPhrase(manifestId),
  };
}

/**
 * Spend the approval on one attempt: an exclusive claim file per key, then the consumed row.
 * → { ok: true, approval } | { ok: false, status, reason }.
 */
export function consumeApproval(
  root,
  token,
  { ledgerId = null, now = new Date(), fs = nodeFs } = {},
) {
  const claim = path.join(root, CLAIMS_REL, `${String(token.key).replace(/[^\w.-]/g, "_")}`);
  fs.mkdirSync(path.dirname(claim), { recursive: true });
  try {
    fs.writeFileSync(claim, `${token.manifestId}\n`, { flag: "wx" });
  } catch (e) {
    if (e?.code !== "EEXIST") throw e;
    return {
      ok: false,
      status: "approval_used",
      reason: `approval key ${token.key} was already spent`,
    };
  }
  const row = {
    kind: "consumed",
    manifestId: token.manifestId,
    key: token.key,
    route: token.route ?? null,
    actor: token.actor ?? null,
    ledgerId,
    at: now.toISOString(),
  };
  appendApprovalRow(root, row, fs);
  return { ok: true, approval: { manifestId: row.manifestId, key: row.key, route: row.route } };
}

/** The attempt's outcome: exit 0 landed, anything else unknown. */
export function recordOutcome(root, approval, exit, { now = new Date(), fs = nodeFs } = {}) {
  return appendApprovalRow(
    root,
    {
      kind: "outcome",
      manifestId: approval.manifestId,
      key: approval.key,
      outcome: exit === 0 ? "landed" : "unknown",
      exit,
      at: now.toISOString(),
    },
    fs,
  );
}

/** Record what the store holds for every unknown attempt of a manifest. → the rows written. */
export function reconcile(
  root,
  manifestId,
  observed,
  { source, now = new Date(), fs = nodeFs } = {},
) {
  if (observed !== "landed" && observed !== "absent")
    throw new Error(`observed must be landed|absent, got ${observed}`);
  return attempts(readApprovalRows(root, fs), manifestId)
    .filter((a) => a.state === "unknown")
    .map((a) =>
      appendApprovalRow(
        root,
        { kind: "reconciled", manifestId, key: a.key, observed, source, at: now.toISOString() },
        fs,
      ),
    );
}
