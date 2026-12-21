// NO UNCODED NON-ACCEPTED OUTCOME. A revised/rejected agent outcome without a reason code teaches
// nothing: the improvement backlog counts reason codes, so an uncoded "no" is a lost signal. Both
// writers (`telemetry.mjs agent` and `scope-state.mjs stamp-gate --variant approved-with-notes`)
// refuse it and print the exact command to rerun, with the role's code list (`other` included).
// Pure: no fs, no process.

export const NEEDS_REASON = Object.freeze(["revised", "rejected"]);

const SAFE = /^[\w@%+=:,./-]+$/;

/** One argv item as a POSIX-shell word: bare when safe, else double-quoted with escapes. */
export function quoteArg(arg) {
  const s = String(arg);
  return SAFE.test(s) ? s : `"${s.replace(/(["\\$`])/g, "\\$1")}"`;
}

/** `node <script> <argv…> --reason <code>` — any `--reason` already in argv is dropped first. */
export function rerunCommand(script, argv) {
  const kept = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--reason") {
      if (argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith("--")) i++;
      continue;
    }
    kept.push(argv[i]);
  }
  return ["node", script, ...kept.map(quoteArg), "--reason", "<code>"].join(" ");
}

/** The code list for a role, `other` always last and present. */
export const withOther = (codes = []) => [...codes.filter((c) => c !== "other"), "other"];

/**
 * The refusal text, or null when the outcome needs no code or one was given.
 * `reason` "true" (a bare `--reason` flag) counts as missing.
 */
export function reasonRefusal({ agent, outcome, reason, codes, script, argv }) {
  if (!NEEDS_REASON.includes(outcome)) return null;
  if (reason && reason !== "true") return null;
  const list = withOther(codes);
  return [
    `${agent || "agent"} outcome "${outcome}" needs --reason <code>, one of: ${list.join(" ")}`,
    `rerun: ${rerunCommand(script, argv)}`,
  ].join("\n");
}

/** The `telemetry.mjs agent` check: an unknown outcome, or a revised/rejected one with no code. */
export function agentOutcomeRefusal(f, argv, outcomes, codesByAgent) {
  if (!outcomes.includes(f.outcome)) return `--outcome must be one of: ${outcomes.join(", ")}`;
  const codes = codesByAgent[f.agent];
  return reasonRefusal({ ...f, codes, script: ".playdreams/scripts/telemetry.mjs", argv });
}
