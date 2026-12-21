// Screenshot trees (owner request 2026-12-16): the folders whose images the Gallery lists under its
// own Screenshots chip and nowhere else. The capture runners' `.playdreams/var/screenshots/`, and
// any `screenshots/` or `captures/` folder of the project (Godot and Unity shots, perf and postcard
// runs), gitignored or not, whatever the Ignored folders list says about those two names. The
// folders AROUND one still follow the policy, and mandatory folders inside one stay out. Pure.
//
//   screenshotTree(rel, { ignore, devRepo, excludeDirs }) -> true | false | null
//     true: in a screenshot tree; false: in one, but excluded (an ignored parent, a mandatory folder,
//     a legacy excludeDirs entry); null: not in a screenshot tree (the ordinary rules decide).
import { excludedByPolicy, MANDATORY_ANY_DEPTH } from "./art-scan-policy.mjs";

export const SCREENSHOTS_PREFIX = ".playdreams/var/screenshots/";
export const SCREENSHOT_DIR_NAMES = Object.freeze(["screenshots", "captures"]);
const HARNESS_PREFIX = ".playdreams/";

export function screenshotTree(r, { ignore, devRepo = false, excludeDirs = [] } = {}) {
  const segs = r.split("/");
  const dirs = segs.slice(0, -1);
  const runners = r.startsWith(SCREENSHOTS_PREFIX);
  // The dev repo's fixtures hold screenshots/ folders: there only the runners' folder counts.
  if (!runners && (devRepo || r.startsWith(HARNESS_PREFIX))) return null;
  const at = runners ? 3 : dirs.findIndex((s) => SCREENSHOT_DIR_NAMES.includes(s));
  if (at < 0) return null;
  if (!runners && at > 0 && excludedByPolicy(`${segs.slice(0, at).join("/")}/_`, ignore))
    return false;
  // Mandatory folders (.git, test-results, …) stay out even inside a screenshot tree.
  if (dirs.slice(at).some((s) => MANDATORY_ANY_DEPTH.includes(s))) return false;
  if (excludeDirs.some((d) => r === d || r.startsWith(`${d}/`))) return false;
  return true;
}
