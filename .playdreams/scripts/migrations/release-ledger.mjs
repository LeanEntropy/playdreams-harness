// The publish-ledger move (lib/release-ledger-migrate.mjs): .playdreams/var/dani/publish-ledger.jsonl and
// publish-snapshots/ go to .playdreams/var/release/, which the release tool single-writes. Run by
// update-harness through post-update.mjs (lib/update-post-steps.mjs); store-deploy also runs it before
// its first ledger write, so a project that skipped the update step never shadows its old ledger.
//   node .playdreams/scripts/migrations/release-ledger.mjs [--root <dir>]
// Prints one line when it moved something and exits 0 always: the update never fails because of it.
import "../lib/script-run.mjs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "../entrypoint.mjs";
import { migrateLegacyLedger } from "../lib/release-ledger-migrate.mjs";
import { RELEASE_DIR } from "../lib/release-manifest.mjs";

const P = "[release-ledger]";

/** → the lines to print. Never throws. */
export function run(root) {
  try {
    const r = migrateLegacyLedger(root);
    const lines = [];
    if (r.moved.length)
      lines.push(
        `${P} moved ${r.moved.length} item(s) from .playdreams/var/dani/ to ${RELEASE_DIR}/${r.merged ? " (ledgers merged)" : ""}`,
      );
    for (const k of r.kept)
      lines.push(`${P} kept ${k}: the new home already holds that snapshot id`);
    return lines;
  } catch (e) {
    return [
      `${P} not migrated — ${e?.message ?? e}; re-run node .playdreams/scripts/migrations/release-ledger.mjs`,
    ];
  }
}

if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--root");
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(i === -1 ? join(here, "..", "..", "..") : argv[i + 1]);
  const lines = run(root);
  if (lines.length) console.log(lines.join("\n"));
  process.exit(0);
}
