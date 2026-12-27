// Says once, after an update, which lines of the project's own iOS workflow still stop a build over a
// finding, and the edit that changes it (lib/ios-workflow-stops.mjs). It never changes the workflow.
//   node .playdreams/scripts/migrations/ios-workflow-notice.mjs [--root <dir>]
import "../lib/script-run.mjs";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "../entrypoint.mjs";
import { workflowNotice } from "../lib/ios-workflow-stops.mjs";
import { STATE_DIR } from "../paths.mjs";

export const SAID_REL = `${STATE_DIR}/ios-workflow-notice.json`;

/** Prints the notice the first time there is one. Never throws: an update does not fail because of it. */
export function sayOnce(root, { log = console.log, now = new Date() } = {}) {
  try {
    const said = join(root, SAID_REL);
    if (existsSync(said)) return;
    const notices = workflowNotice(root);
    if (!notices.length) return;
    for (const text of notices) log(`[update] ${text}`);
    mkdirSync(dirname(said), { recursive: true });
    writeFileSync(said, `${JSON.stringify({ at: now.toISOString() })}\n`);
  } catch (e) {
    log(`[update] the iOS workflow was not looked at: ${e?.message ?? e}`);
  }
}

if (isEntrypoint(import.meta.url)) {
  const i = process.argv.indexOf("--root");
  const here = dirname(fileURLToPath(import.meta.url));
  sayOnce(resolve(i > 0 ? process.argv[i + 1] : join(here, "../../..")));
}
