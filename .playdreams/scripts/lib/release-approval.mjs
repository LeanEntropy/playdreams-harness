// release-approval — the user's typed approval of ONE release manifest (lib/release-manifest.mjs),
// minted only on the UserPromptSubmit path (hooks/prompt-record.mjs), the same route the budget
// approval takes: that hook fires for what the person submits, never for an agent's tool call.
//
// The phrase is the whole prompt, exactly `approve release rel_<24 hex>`. The minted row carries a
// fresh idempotency key (one per approval), a 24h expiry, the session, the actor, the hash of the
// phrase and an HMAC over all of it under a per-checkout random key. verifyToken accepts a row only
// when its HMAC verifies AND the phrase hash is in the owner-prompt record the same hook wrote
// moments before (lib/owner-prompts.mjs): a row an agent appends by hand fails both checks.
//
// THIS IS A GUARDRAIL, NOT A TRUST BOUNDARY (as budget-guard.mjs says of its own case): every file
// here is readable by an agent with a shell, and the key with it. hooks/release-guard.mjs denies the
// tool writes, the key reads and a shell command carrying the phrase; a script assembled at runtime
// slips past. Runtime state, in the MAIN checkout's gitignored var/state/.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import nodeFs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { STATE_DIR } from "../paths.mjs";
import { matchPrompts, normalizeQuote, recordPrompt } from "./owner-prompts.mjs";
import { manifestSummary, readManifest } from "./release-manifest.mjs";

export const APPROVALS_REL = `${STATE_DIR}/release-approvals.jsonl`;
export const MINT_KEY_REL = `${STATE_DIR}/release-mint.key`;
export const APPROVE_RELEASE_RE = /^approve release (rel_[0-9a-f]{24})$/;
export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
// The owner-prompt line and the minted row are written by the same hook run, seconds apart.
const PROMPT_SKEW_MS = 10 * 60 * 1000;

export const approvalPhrase = (id) => `approve release ${id}`;
/** What the person runs in their own terminal (lib/release-terminal.mjs). */
export const approveCmd = (id) =>
  `node .playdreams/scripts/store-deploy.mjs approve --manifest ${id}`;
const sha = (s) => createHash("sha256").update(s).digest("hex");

function readKey(root, fs, create) {
  const p = path.join(root, MINT_KEY_REL);
  try {
    return fs.readFileSync(p, "utf8").trim();
  } catch {
    if (!create) return null;
  }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  try {
    fs.writeFileSync(p, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
  } catch (e) {
    if (e?.code !== "EEXIST") throw e;
  }
  return fs.readFileSync(p, "utf8").trim();
}

const MINTED_FIELDS = ["kind", "manifestId", "key", "mintedAt", "expiresAt", "session", "actor"];
const macBody = (row) =>
  JSON.stringify([...MINTED_FIELDS, "route", "promptHash"].map((k) => [k, row[k] ?? null]));
const macOf = (key, row) => createHmac("sha256", key).update(macBody(row)).digest("hex");

/** Every approval-store row (minted, consumed, outcome, reconciled), oldest first. */
export function readApprovalRows(root, fs = nodeFs) {
  let text = "";
  try {
    text = fs.readFileSync(path.join(root, APPROVALS_REL), "utf8");
  } catch {
    return [];
  }
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r === "object") rows.push(r);
    } catch {
      /* a torn line is not a row */
    }
  }
  return rows;
}

/** Append one lifecycle row (store-deploy's consumed/outcome/reconciled). Tool code only. */
export function appendApprovalRow(root, row, fs = nodeFs) {
  const p = path.join(root, APPROVALS_REL);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, `${JSON.stringify(row)}\n`);
  return row;
}

/**
 * Mint the approval for this UserPromptSubmit payload, or null when the prompt is not exactly the
 * phrase. → { ok, message, row? }. Never throws.
 */
export function mintApproval(
  root,
  payload,
  { now = new Date(), actor = "human:chat", fs = nodeFs } = {},
) {
  const prompt = String(payload?.prompt ?? "").trim();
  const m = APPROVE_RELEASE_RE.exec(prompt.toLowerCase());
  if (!m || (payload?.hook_event_name && payload.hook_event_name !== "UserPromptSubmit"))
    return null;
  const id = m[1];
  try {
    const man = readManifest(root, id, fs);
    if (!man.ok) return { ok: false, message: `[release] ${id} was not approved: ${man.reason}` };
    const row = {
      kind: "minted",
      manifestId: id,
      key: randomUUID(),
      mintedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + APPROVAL_TTL_MS).toISOString(),
      session: typeof payload?.session_id === "string" ? payload.session_id : null,
      actor,
      route: "terminal",
      promptHash: sha(normalizeQuote(approvalPhrase(id))),
    };
    row.mac = macOf(readKey(root, fs, true), row);
    appendApprovalRow(root, row, fs);
    return {
      ok: true,
      row,
      message:
        man.manifest.fields.operation === "release-exception"
          ? `[release] allowed for 24h (by ${actor}): this build of ${man.manifest.fields.app} may go to ${man.manifest.fields.track} without ${man.manifest.fields.requirements}. Run the command again; the upload itself is approved separately.`
          : man.manifest.fields.operation === "first-version-code"
            ? `[release] confirmed version code ${man.manifest.fields.versionCode} for ${man.manifest.fields.app} (by ${actor}). Run the release command again.`
            : `[release] approved ${id} for one upload within 24h (by ${actor}): ` +
              `${manifestSummary(man.manifest)}. Re-run the same store-deploy command to send it.`,
    };
  } catch (e) {
    return { ok: false, message: `[release] ${id} was not approved: ${e?.message ?? e}` };
  }
}

/**
 * The same approval, typed in a terminal (lib/release-terminal.mjs), on both hosts. The person types the
 * phrase of this manifest and it is recorded as the hook records it. Only a real terminal that no agent
 * opened is asked (art-gen-consent.mjs notHumanTerminal, as for the budget); else the reason is printed.
 * KNOWN LIMIT: this is a guardrail against mistakes, not a lock. A program that imports this function can
 * hand it an `input` that only says it is a terminal, and answer for the person. The same program could
 * read the signing key from the disk, so checking the terminal harder would not close it.
 * → "approved" | "no-terminal" | "refused"
 */
export async function approveInTerminal(
  root,
  manifest,
  { input = process.stdin, output = process.stdout, env = process.env } = {},
) {
  // Loaded here: the release hook imports this file and needs none of it.
  const { notHumanTerminal } = await import("../art-gen-consent.mjs");
  const why = notHumanTerminal({ env, stdin: input, stdout: output });
  if (why) {
    output.write(`Your approval was not asked for: ${why}.\n`);
    return "no-terminal";
  }
  const phrase = approvalPhrase(manifest.id);
  const rl = createInterface({ input, output });
  const answer = await new Promise((done) => {
    rl.on("close", () => done(""));
    rl.question(
      `\nTo confirm, type or paste this line. To stop, press Enter.\n\n${phrase}\n\n> `,
    ).then(done, () => done(""));
  });
  rl.close();
  if (answer.trim().toLowerCase() !== phrase) return "refused";
  const payload = { hook_event_name: "UserPromptSubmit", prompt: phrase };
  recordPrompt(root, payload);
  return mintApproval(root, payload, { actor: "human:terminal" })?.ok ? "approved" : "refused";
}

function macValid(key, row) {
  if (!key || typeof row?.mac !== "string" || !/^[0-9a-f]{64}$/.test(row.mac)) return false;
  return timingSafeEqual(Buffer.from(macOf(key, row), "hex"), Buffer.from(row.mac, "hex"));
}

/**
 * Each minted row for `manifestId` with the reason it is not a genuine, live approval (null when it
 * is). A typed prompt backs AT MOST ONE minted row: rows are paired oldest first with the nearest
 * unclaimed owner-prompt entry for the phrase, so a copied or forged extra row finds none.
 */
export function judgeTokens(root, manifestId, { now = new Date(), fs = nodeFs, rows } = {}) {
  const minted = (rows ?? readApprovalRows(root, fs)).filter(
    (r) => r?.kind === "minted" && r.manifestId === manifestId,
  );
  const key = readKey(root, fs, false);
  const typed = matchPrompts(root, approvalPhrase(manifestId)).map((e) => Date.parse(e.at));
  const claimed = new Set();
  return minted.map((row) => {
    if (!macValid(key, row))
      return { row, defect: "its signature does not verify — only the chat hook mints approvals" };
    const t = Date.parse(row.mintedAt);
    let best = -1;
    for (let i = 0; i < typed.length; i++) {
      if (claimed.has(i) || !(Math.abs(typed[i] - t) <= PROMPT_SKEW_MS)) continue;
      if (best < 0 || Math.abs(typed[i] - t) < Math.abs(typed[best] - t)) best = i;
    }
    if (best < 0) return { row, defect: "no typed approval in the owner-prompt record backs it" };
    claimed.add(best);
    if (Date.parse(row.expiresAt) <= now.getTime())
      return { row, defect: "it expired (approvals last 24h)" };
    return { row, defect: null };
  });
}

/**
 * The newest genuine approval for a manifest id → { ok: true, token } | { ok: false, reason }.
 * Lifecycle (consumed / outcome) is the caller's (lib/release-gate.mjs).
 */
export function verifyToken(root, manifestId, opts = {}) {
  const judged = judgeTokens(root, manifestId, opts);
  if (!judged.length) return { ok: false, reason: `no approval for ${manifestId}` };
  const good = judged.filter((j) => !j.defect);
  if (good.length) return { ok: true, token: good[good.length - 1].row };
  const last = judged[judged.length - 1].defect;
  return { ok: false, reason: `the approval for ${manifestId} is not valid: ${last}` };
}
