// The line that names what a guard refused: the one step of the command that is refused on its own, or
// the word in it that names the guarded thing. A person and an agent can then see a false block at once.
// Words only: the decision is made. Pure, no spawn, no fs.
import { redactSecrets } from "./redact-secrets.mjs";

const MAX = 160;
const MAX_STEPS = 40;
const LEAD = /^(?:(?:do|then|else|elif|if|while|until|!|\{|\()\s*)+/;
const GUARDED =
  /[^\s"'`;|&<>()=,]*(?:\bconfig\.json|budget|spend|release|prompt-record|owner-prompts|compat-keys|tool-compat|review-rejections|\.env\b|GITHUB_\w+|PLAYDREAMS_\w+|\.playdreams)[^\s"'`;|&<>()=,]*/gi;

/** The command's steps as typed: cut at `;`, a new line, `&&` and `||` outside quotes and brackets. */
function steps(command) {
  const out = [];
  let from = 0;
  let depth = 0;
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "\\") i++;
    else if (quote) quote = c === quote ? null : quote;
    else if (c === "'" || c === '"') quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (
      depth <= 0 &&
      (c === ";" || c === "\n" || /^(?:&&|\|\|)/.test(command.slice(i, i + 2)))
    ) {
      out.push(command.slice(from, i));
      if (c === "&" || c === "|") i++;
      from = i + 1;
    }
  }
  return [...out, command.slice(from)].map((s) => s.trim().replace(LEAD, "")).filter(Boolean);
}

const quoted = (text) => {
  const line = redactSecrets(text).replace(/\s+/g, " ").trim();
  return `\`${line.length > MAX ? `${line.slice(0, MAX)}...` : line}\``;
};

/** `refused(step)`: would the guard refuse this step alone? */
export function blockedPart(command, refused) {
  const all = steps(command);
  // A step may need what came before it: the variables, or the loop it stands in.
  const alone = (step, i) => {
    const sets = all.slice(0, i).filter((x) => /^\$?\w+\s*=\s*\S*$/.test(x));
    const loop = all.slice(0, i).findLast((x) => /^for\s+\w+\s+in\s/.test(x));
    const run = loop && !/^(?:for|done)\b/.test(step) ? `${loop}; do ${step}; done` : step;
    return refused(step) || refused([...sets, run].join("; "));
  };
  const step = all.length > 1 && all.length <= MAX_STEPS ? all.find(alone) : null;
  if (step) return quoted(step);
  const names = [...new Set((command.match(GUARDED) ?? []).map((n) => quoted(n)))].slice(0, 3);
  return names.length && command.length > MAX / 2
    ? `${names.join(", ")} in ${quoted(command)}`
    : quoted(command);
}

/**
 * A refused shell call's message with the line added. `check`: the guard that refused it; one that
 * protects a file is asked about each step alone, any other may keep notes and is not run again.
 */
export function withPart(message, payload, check, { limit = false } = {}) {
  const command = payload?.tool_input?.command;
  if (typeof command !== "string" || limit || check.quiet || /: guard error/.test(message))
    return message;
  const refused = (step) => {
    try {
      return check.run({ ...payload, tool_input: { ...payload.tool_input, command: step } })?.block;
    } catch {
      return false;
    }
  };
  const part = blockedPart(command, check.protected || check.pure ? refused : () => false);
  return `${message}\nBlocked part: ${part}`;
}
