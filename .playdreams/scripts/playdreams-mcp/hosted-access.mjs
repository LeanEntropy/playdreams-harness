// Access state for the hosted forwarder (sign-in plan §8, §9): the trial minted on the first hosted
// call with no key, the one sign-in offer per session (marker .playdreams/var/state/
// signin-offered.json with the session id), the trial warning from 2 days left (once per session),
// the latest trial counters, and the key file's `refused: {reason, key_id}` record the session
// banner reads (written on rotated / unknown-key / revoked for the key in use, cleared on success).
// No line, record or marker ever carries a key.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keyIdOf, readKeyFile, tmpPathFor, writeKeyFile } from "../lib/pd-key-file.mjs";
import { agentSentence, trialWarningLine } from "../lib/pd-key-reasons.mjs";
import { isPdOrigin } from "../lib/pd-origins.mjs";
import { STATE_DIR } from "../paths.mjs";

export const MARKER_REL = `${STATE_DIR}/signin-offered.json`;
export const WARN_DAYS = 2;
const MINT_RETRY_MS = 60_000;
const MARKED = new Set(["rotated", "unknown-key", "revoked"]);
const CONNECT = "node .playdreams/scripts/pd-key.mjs connect --json";

export const sessionIdOf = (env = process.env) =>
  env.CLAUDE_CODE_SESSION_ID || env.CLAUDE_SESSION_ID || `pid-${randomBytes(6).toString("hex")}`;

/** The offer line around a reason's fixed sentence, or null for a reason with none. */
export function offerLine(reason) {
  const s = agentSentence(reason);
  return s
    ? `[PlayDreams sign-in] Tell the user once, word for word: "${s}" On yes, run \`${CONNECT}\` in one Bash call.`
    : null;
}

/**
 * createAccess({ root, keyFile, mintTrial, sessionId, now, run }) → { mint(u), offer(reason),
 * onSuccess(trial), onRefused(reason, key, trial), trial() }. `mintTrial()` is ensureTrial bound to
 * this install (or null: never mint). `keyFile` null: no refused record is kept. `run` is
 * writeKeyFile's spawner (tests stub icacls).
 */
export function createAccess({
  root,
  keyFile,
  mintTrial = null,
  sessionId = sessionIdOf(),
  now = Date.now,
  run,
}) {
  const markerFile = join(root, MARKER_REL);
  let marker = null;
  let mintInflight = null;
  let mintBlockedUntil = 0;
  let mintReason = "no-key";
  let latest = null;
  let refusedChecked = false;

  const readMarker = () => {
    if (marker) return marker;
    try {
      const m = JSON.parse(readFileSync(markerFile, "utf8"));
      marker = m?.session === sessionId ? m : { session: sessionId };
    } catch {
      marker = { session: sessionId };
    }
    return marker;
  };
  const once = (field, value) => {
    const m = readMarker();
    if (m[field]) return false;
    m[field] = value;
    const tmp = tmpPathFor(markerFile);
    try {
      mkdirSync(join(markerFile, ".."), { recursive: true });
      writeFileSync(tmp, `${JSON.stringify({ ...m, at: new Date(now()).toISOString() })}\n`);
      renameSync(tmp, markerFile);
    } catch {
      rmSync(tmp, { force: true });
    }
    return true;
  };
  const editKeyFile = (fn) => {
    if (!keyFile) return;
    try {
      const cur = readKeyFile(keyFile) ?? {};
      const next = fn(cur);
      if (next) writeKeyFile(keyFile, next, run ? { run } : {});
    } catch {}
  };

  return {
    /** Mints a trial for a canonical upstream; null on success, else the offer reason. */
    async mint(u) {
      if (!mintTrial || !isPdOrigin(u?.url)) return "no-key";
      if (now() < mintBlockedUntil) return mintReason;
      mintInflight ??= (async () => {
        let r;
        try {
          r = await mintTrial();
        } catch {
          r = { ok: false, reason: "unreachable" };
        }
        if (r?.ok) return null;
        mintReason = r?.reason === "trial-exists" ? "trial-ended" : "no-key";
        mintBlockedUntil = r?.reason === "unreachable" ? now() + MINT_RETRY_MS : Infinity;
        return mintReason;
      })().finally(() => {
        mintInflight = null;
      });
      return mintInflight;
    },
    /** The sign-in offer line, the first time in this session only; else null. */
    offer(reason) {
      const line = offerLine(reason);
      return line && once("offered", reason) ? line : null;
    },
    /** After a live answer: keeps the counters, clears a stale refusal, maybe the warning line. */
    onSuccess(trial) {
      if (trial) latest = { ...trial, at: new Date(now()).toISOString() };
      if (!refusedChecked) {
        refusedChecked = true;
        editKeyFile((cur) => {
          if (!cur.refused) return null;
          const { refused: _gone, ...rest } = cur;
          return rest;
        });
      }
      if (!trial || trial.days > WARN_DAYS) return null;
      return once("warned", true) ? trialWarningLine(trial.days) : null;
    },
    /** After an auth refusal: keeps the counters; records rotated/unknown-key/revoked. */
    onRefused(reason, key, trial) {
      if (trial) latest = { ...trial, at: new Date(now()).toISOString() };
      if (!MARKED.has(reason) || !key) return;
      const key_id = keyIdOf(key);
      refusedChecked = false;
      editKeyFile((cur) =>
        cur.refused?.reason === reason && cur.refused?.key_id === key_id
          ? null
          : { ...cur, refused: { reason, key_id } },
      );
    },
    trial: () => latest,
  };
}
