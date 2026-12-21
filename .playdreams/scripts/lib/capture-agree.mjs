import { ERROR_RE } from "../run-smoke-boot-only.mjs";

// Pure: a saved shot is a pass only when the run agrees with it — no runtime-error line in the
// combined output (run-smoke's ERROR_RE: zero tolerated) and, when Godot exited on its own (code not
// null), exit 0. Either disagreement fails the capture; a non-ok result passes through untouched.
// Lives here for run-capture.mjs's line budget; re-exported from run-capture.mjs.
export function okAgrees(result, output, code = null) {
  if (result.status !== "ok") return result;
  const errors = String(output)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => ERROR_RE.test(l));
  if (errors.length > 0) return { ...result, status: "runtime_errors", error: errors[0], errors };
  if (code != null && code !== 0)
    return { ...result, status: "error", error: `godot exited ${code} after the shot` };
  return result;
}
