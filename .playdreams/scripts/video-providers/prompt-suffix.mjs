// The one place the magenta background instruction is defined. No commercial video API outputs
// alpha, so the background must be FORCED in the prompt: every generated clip is rendered on a
// flat #FF00FF ground that the matte code (jen-frames-matte) later keys on. This suffix is a
// constant in code — not a value a model or a user is asked to remember, and not something any
// request field can edit — and it exists to match that exact magenta. The generate path appends
// it (spec §5.4) and the provider adapter refuses to submit a prompt that lacks it, so a clip can
// never be spent on with an unmattable background.
//
// Task 10's sprite-studio-generate.mjs imports appendMagentaSuffix from here; the Generate modal
// shows MAGENTA_PROMPT_SUFFIX greyed and read-only under the prompt box.

// EXACT text — byte-identical to spec §5.4 and to what the matte keys on. Do not reword.
export const MAGENTA_PROMPT_SUFFIX =
  "on a solid flat #FF00FF magenta background, static locked camera, subject fully in frame, no shadow cast on the background, no background detail";

// Append the fixed suffix to a base prompt. Single argument by construction: there is no
// parameter through which a caller (or a request field) could substitute a different suffix, so
// "never editable" is a property of the signature, not a rule someone has to follow. Idempotent —
// a prompt that already ends with the suffix is returned unchanged, so a double append can never
// duplicate the instruction.
export function appendMagentaSuffix(basePrompt) {
  const base = String(basePrompt ?? "").trim();
  if (base.endsWith(MAGENTA_PROMPT_SUFFIX)) return base;
  if (base === "") return MAGENTA_PROMPT_SUFFIX;
  return `${base}, ${MAGENTA_PROMPT_SUFFIX}`;
}

// The boundary predicate the adapter uses before spending: is the magenta ground present at all?
// Trailing whitespace (a stray newline from a textarea) is trimmed before the check, so a prompt
// that genuinely ends with the suffix is not falsely blocked; the exact-suffix discipline otherwise
// stands — no reword or truncation of the suffix passes.
export function hasMagentaSuffix(prompt) {
  return String(prompt ?? "")
    .trimEnd()
    .endsWith(MAGENTA_PROMPT_SUFFIX);
}
