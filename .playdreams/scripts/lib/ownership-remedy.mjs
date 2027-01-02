// The remedy half of an ownership refusal — names WHERE the refused identity came from, because the
// fix depends on it. ownership.resolveWriters reports the source:
//   "runtime"       — the agent identity the hook runtime put on a SUBAGENT's tool payload;
//   "dispatch-binding" — the running implementer's dispatch ID;
//   "claims+marker" — live per-agent track claims plus the session-global adoption marker;
//   "marker"        — the session-global adoption marker alone (also the default when unknown).
// Message only: nothing here changes an allow/deny decision.
import { ACTIVE_TRACK, TRACK_CLAIMS_DIR } from "../paths.mjs";

const NO_FLIP =
  "Never flip-write-restore the marker — it races with concurrent dispatches and silently " +
  "disables the guard for everyone.";

export function ambiguousRemedy(personas, permitted, blocking) {
  return (
    `TWO PERSONA IDENTITIES ARE LIVE for this session (${personas.join(", ")}) and they ` +
    `disagree about this path — ${permitted.join(", ")} may write it, ${blocking.join(", ")} ` +
    `may not — so the guard cannot tell which of them is writing and REFUSES rather than ` +
    `excusing the write on the candidate that happens to own it (that turns two active ` +
    `personas into no partition at all). Resolve the identity, then retry: the session-global ` +
    `marker (${ACTIVE_TRACK}) must not be a stale inline adoption while a persona dispatch ` +
    `runs — return the main session to /orchestrator — and a finished dispatch must release ` +
    `its claim (\`node .playdreams/scripts/ownership.mjs --list-claims\`, then ` +
    `\`--release-track <id>\`). ${NO_FLIP}`
  );
}

export function sourceRemedy(source, tracks, allTracks) {
  if (source === "dispatch-binding")
    return (
      "This dispatch is bound to the dev track. The user can request an " +
      "`OWNERSHIP-GRANT: dev <glob>` line covering this path in the dispatch prompt " +
      "or write the file themselves."
    );
  if (source === "runtime")
    return (
      `This identity came from the runtime agent identity on this tool call (you are a ` +
      `DISPATCHED SUBAGENT of type '${tracks.join(", ")}', judged as yourself) — not from ` +
      `${ACTIVE_TRACK}, so editing that marker or claiming a track changes nothing. If this ` +
      `write is legitimately yours, the orchestrator must add an \`OWNERSHIP-GRANT: <track> ` +
      `<glob>\` line covering the path to your dispatch prompt.`
    );
  if (source === "claims+marker")
    return (
      `This identity came from the live track claims (${TRACK_CLAIMS_DIR}/) together with ` +
      `${ACTIVE_TRACK}, the SESSION-GLOBAL adoption marker. If a claim is stale (its dispatch ` +
      `finished), release it: \`node .playdreams/scripts/ownership.mjs --list-claims\`, then ` +
      `\`--release-track <id>\`; a stale inline adoption is cleared by returning the main ` +
      `session to /orchestrator. ${NO_FLIP}`
    );
  return (
    `This identity came from ${ACTIVE_TRACK}, the SESSION-GLOBAL adoption marker — it is not ` +
    `the identity of a dispatched subagent. If you ARE the designated single writer (a ` +
    `dispatched persona), claim your own track instead of editing that marker: ` +
    `\`node .playdreams/scripts/ownership.mjs --claim-track <${allTracks.join("|")}>\` at the start ` +
    `of your run and \`--release-track <id>\` at the end. ${NO_FLIP}`
  );
}
