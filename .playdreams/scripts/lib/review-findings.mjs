// Durable review findings per feature (plan 8.1, safeguard 5). A REVIEW dispatch that declares a
// feature (`FEATURE: <ID>` + an `AUTHORED-BY:` or `BRIEF: reviewer` line) leaves a pending
// entry at PreToolUse (feature-dispatch-gate), keyed by its tool_use_id. When that reviewer STOPS
// (SubagentStop — the only point that sees a background dispatch's result), its final message and any
// SubagentHandback reports are appended to .playdreams/var/reviews/<ID>.jsonl and the entry is
// dropped. No orchestrator step to forget; the findings outlive the chat. var/reviews/ is outside the
// gitignored var/state/, so a project can commit them. One JSON line per review round.
//
// REJECTION STATE (review fix #5): each landed round is also read for its verdict (the reviewer brief
// ends with `verdict: pass | conditional-pass | fail`). Anything but a clear `pass` — including no
// verdict at all — leaves a structured OPEN REJECTION per feature under var/state/review-rejections/.
// Each repair spends a fix attempt. Only a passing re-review of the same feature and verify epoch
// closes the rejection. A user override permits completion without changing the review result.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { readJsonSafe, SCOPE_STATE, STATE_DIR, VAR_DIR } from "../paths.mjs";

export const REVIEWS_DIR = `${VAR_DIR}/reviews`;
export const REVIEW_PENDING_DIR = `${STATE_DIR}/review-pending`;
export const REVIEW_REJECTIONS_DIR = `${STATE_DIR}/review-rejections`;
const MAX_TEXT = 200_000;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export const findingsPath = (root, id) => join(root, REVIEWS_DIR, `${id}.jsonl`);
const pendingPath = (root, toolUseId) => join(root, REVIEW_PENDING_DIR, `${toolUseId}.json`);
const rejectionPath = (root, id) => join(root, REVIEW_REJECTIONS_DIR, `${id}.json`);

// `(?![\w-])`, not `\b`: `\b` matched before the `-` of PASS-WITH-FIXES and read it as a pass (H2).
// A markdown heading, quote or list marker and a bold label (`**Verdict:**`) may lead the line.
const VERDICT_LINE =
  /^\s*(?:[#>*-]\s*)*(?:\*\*)?verdict(?:\*\*)?\s*(?::\s*(?:\*\*)?\s*|\*\*\s*:?\s*)(pass(?:-with-[\w-]+)?|conditional[- ]pass|fail)(?![\w-])/i;
// Only a bare `pass` closes a rejection: `pass-with-*` and `conditional pass` are conditional.
const verdictOf = (v) => (/^pass$|^fail$/.test(v) ? v : "conditional-pass");

/** One verdict across all declared lines. Codex supplies its stricter line format. */
export function reviewVerdict(text, pattern = VERDICT_LINE) {
  let result = null;
  for (const line of String(text ?? "").split(/\r\n?|\n/)) {
    const match = pattern.exec(line);
    if (!match) continue;
    const value = verdictOf(match[1].toLowerCase());
    if (result && result !== value) return "fail";
    result = value;
  }
  return result;
}

/** -> { open: false } | { open: true, ...row } (an unreadable rejection file reads as open). */
export function openRejection(root, id) {
  if (!ID_RE.test(String(id ?? ""))) return { open: false };
  const p = rejectionPath(root, id);
  if (!existsSync(p)) return { open: false };
  try {
    return { open: true, ...JSON.parse(readFileSync(p, "utf8")) };
  } catch {
    return { open: true, verdict: null, damaged: true };
  }
}

export function clearRejection(root, id) {
  if (ID_RE.test(String(id ?? ""))) rmSync(rejectionPath(root, id), { force: true });
}

// A background reviewer can finish after another rejection or repair. Bind its pass to the
// rejection and verification epoch it actually saw, even if the status later becomes reviewed.
function reviewTarget(root, id) {
  const rejection = openRejection(root, id);
  if (!rejection.open) return null;
  const feature = readJsonSafe(join(root, SCOPE_STATE), null)?.feature;
  const epoch = feature?.id === id ? feature.startedAt : null;
  return JSON.stringify([rejection.dispatchId, rejection.at, epoch]);
}

/** PreToolUse: remember which features this review dispatch covers. Returns false when not keyed. */
export function recordPendingReview(root, toolUseId, review) {
  const { features, model, authoredBy, description, floor } = review;
  if (!ID_RE.test(String(toolUseId ?? "")) || !features?.length) return false;
  const p = pendingPath(root, toolUseId);
  mkdirSync(dirname(p), { recursive: true });
  const at = new Date().toISOString();
  const targets = Object.fromEntries(features.map((id) => [id, reviewTarget(root, id)]));
  const pending = { toolUseId, features, model, authoredBy, description, floor, at, targets };
  writeFileSync(p, JSON.stringify(pending));
  return true;
}

/** Is there a pending feature review for this dispatch? (cheap check before loading the texts) */
export const hasPendingReview = (root, toolUseId) =>
  ID_RE.test(String(toolUseId ?? "")) && existsSync(pendingPath(root, toolUseId));

/** SubagentStop: append the reviewer's texts for its pending entry, then drop it. -> ids written. */
export function recordReviewOnStop(root, toolUseId, texts, now = () => new Date().toISOString()) {
  if (!ID_RE.test(String(toolUseId ?? ""))) return [];
  const p = pendingPath(root, toolUseId);
  let pending;
  try {
    pending = JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return [];
  }
  const findings = texts.filter((t) => typeof t === "string" && t.trim()).join("\n\n");
  const row = {
    at: now(),
    dispatchId: toolUseId,
    model: pending.model ?? "inherit",
    authoredBy: pending.authoredBy ?? null,
    // The reviewer floor: "checked", or "rank not checked" for a model only the setting names.
    floor: pending.floor ?? null,
    description: pending.description ?? "",
    findings: findings.slice(0, MAX_TEXT),
  };
  row.verdict = reviewVerdict(findings);
  const ids = (pending.features ?? []).filter((id) => ID_RE.test(String(id)));
  for (const id of ids) {
    const f = findingsPath(root, id);
    mkdirSync(dirname(f), { recursive: true });
    appendFileSync(f, `${JSON.stringify({ feature: id, ...row })}\n`);
    if (row.verdict === "pass") {
      if (pending.targets?.[id] && pending.targets[id] === reviewTarget(root, id))
        clearRejection(root, id);
    } else {
      const r = rejectionPath(root, id);
      mkdirSync(dirname(r), { recursive: true });
      const rej = { feature: id, at: row.at, dispatchId: toolUseId, verdict: row.verdict };
      writeFileSync(r, JSON.stringify(rej));
    }
  }
  rmSync(p, { force: true });
  return ids;
}

/** Every recorded round for a feature, oldest first (unparseable lines skipped). */
export function readFindings(root, id) {
  let text = "";
  try {
    text = readFileSync(findingsPath(root, id), "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
}
