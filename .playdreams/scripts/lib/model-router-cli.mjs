// CLI argument parsing for model-router.mjs (split out to keep the router under the line cap).
//
// Parsed positionally with flag VALUES consumed, not by "first arg that isn't a flag": the old
// scan read `--authoredBy opus review` as taskType "opus" → the sonnet fallback → exit 0. The
// output of this CLI is fed straight into a dispatch's `model:`, so a silent wrong answer is worse
// than no answer. Anything unrecognised is an error, never a default.
const VALUE_FLAGS = new Set(["authoredBy", "prefer", "feature"]);

export function parseCliArgs(argv) {
  const out = { taskType: undefined, authoredBy: undefined, prefer: undefined, escalate: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--escalate") {
      out.escalate = true;
    } else if (arg.startsWith("--") && VALUE_FLAGS.has(arg.slice(2))) {
      const value = argv[i + 1];
      // A missing value must not silently mean "not supplied", and the next FLAG must not be
      // eaten as this one's value (`--authoredBy --escalate` is a mistake, not an empty author).
      if (value === undefined || value.startsWith("--")) {
        throw new TypeError(`missing value for ${arg}`);
      }
      out[arg.slice(2)] = value;
      i++;
    } else if (arg.startsWith("-")) {
      throw new TypeError(
        `unknown flag: ${arg} (valid: --authoredBy <tier>, --prefer <tier>, --escalate, --feature <id>)`,
      );
    } else if (out.taskType === undefined) {
      out.taskType = arg;
    } else {
      throw new TypeError(`unexpected argument: ${JSON.stringify(arg)}`);
    }
  }
  out.taskType ??= "implement";
  return out;
}
