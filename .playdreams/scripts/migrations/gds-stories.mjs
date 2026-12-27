// The GDS production half is retired (plan 8.3): an unfinished legacy GDS story becomes a native plan
// (lib/gds-story-bridge.mjs) that /execute-plan finishes. Run by update-harness through
// post-update.mjs (lib/update-post-steps.mjs); `/game-status` runs it with --check.
//   node .playdreams/scripts/migrations/gds-stories.mjs [--root <dir>] [--check]
// --check writes nothing. Prints one line per in-flight story (silent when none). Exits 0, except on a
// failure in an update's trial (lib/update-step-exit.mjs).
import "../lib/script-run.mjs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "../entrypoint.mjs";
import { bridgeLegacyStories } from "../lib/gds-story-bridge.mjs";
import { stepExit } from "../lib/update-step-exit.mjs";

const P = "[gds-stories]";

/** -> the lines to print. Never throws; a failure calls `onError`. */
export function run(root, { check = false, date, onError = () => {} } = {}) {
  try {
    const rows = bridgeLegacyStories(root, { write: !check, date });
    if (!rows.length) return [];
    const lines = [
      `${P} the GDS production half (stories, sprint, dev-story, code-review) is retired — ${rows.length} unfinished story(ies) finish through /execute-plan:`,
    ];
    const noted = new Set();
    for (const r of rows) {
      if (r.collision && !noted.has(r.key) && noted.add(r.key))
        lines.push(
          `${P}   note: ${r.collision.length} stories share the name ${r.key} (${r.collision.join(", ")}) — each gets its own plan`,
        );
      if (r.exists && !r.valid) {
        lines.push(
          `${P}   ${r.key} (${r.status}, ${r.source}) — the plan at ${r.plan} is not usable: ${r.problem}. ` +
            `Move it aside (keep any edits you want), then re-run node .playdreams/scripts/migrations/gds-stories.mjs; the story file is untouched.`,
        );
        continue;
      }
      if (!r.exists) {
        lines.push(
          `${P}   ${r.key} (${r.status}) — no plan yet: node .playdreams/scripts/migrations/gds-stories.mjs writes ${r.plan}`,
        );
        continue;
      }
      const state = r.created ? "bridged to" : "plan at";
      lines.push(`${P}   ${r.key} (${r.status}) — ${state} ${r.plan}: run /execute-plan ${r.plan}`);
    }
    return lines;
  } catch (e) {
    onError(e);
    return [
      `${P} not bridged — ${e?.message ?? e}; re-run node .playdreams/scripts/migrations/gds-stories.mjs`,
    ];
  }
}

if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--root");
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(i === -1 ? join(here, "..", "..", "..") : argv[i + 1]);
  let failed = false;
  const onError = () => {
    failed = true;
  };
  const lines = run(root, { check: argv.includes("--check"), onError });
  if (lines.length) console.log(lines.join("\n"));
  process.exit(stepExit(failed));
}
