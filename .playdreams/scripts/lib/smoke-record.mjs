// smoke-record — a real build of a platform is its test build too. The export commands write it down here, so it
// also replaces an older failure in the export-smoke record.
import path from "node:path";
import { exportSmokeVerdict } from "../export-smoke.mjs";
import { readJsonSafe, SCOPE_STATE } from "../paths.mjs";
import { writeJsonAtomic } from "../sprite-studio-fs.mjs";
import { EXPORT_SMOKE } from "./build-verify-store.mjs";
import { savedRows, smokeRows } from "./smoke-target.mjs";

/** `by` names the command that built it. Never throws: the build is done either way. */
export function recordBuilt(root, platform, by, { now } = {}) {
  try {
    const file = path.join(root, EXPORT_SMOKE);
    const old = readJsonSafe(file);
    const declared = readJsonSafe(path.join(root, SCOPE_STATE))?.targets ?? old?.declared;
    if (!declared?.includes(platform)) return false;
    const before = savedRows(old, declared);
    const targets = smokeRows(declared, [{ target: platform, ok: true, by }], { before, now });
    const results = declared.map((target) => {
      const { status, reason } = targets[target];
      return { target, ok: { pass: true, fail: false }[status] ?? null, reason };
    });
    const verdict = exportSmokeVerdict({ declared, results });
    writeJsonAtomic(file, { declared, verdict, targets }, path.dirname(file));
    return true;
  } catch {
    return false;
  }
}
