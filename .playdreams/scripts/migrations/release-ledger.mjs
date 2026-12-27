// The publish-ledger move (lib/release-ledger-migrate.mjs): .playdreams/var/dani/publish-ledger.jsonl and
// publish-snapshots/ go to .playdreams/var/release/, which the release tool single-writes. Run by
// update-harness through post-update.mjs (lib/update-post-steps.mjs); store-deploy also runs it before
// its first ledger write, so a project that skipped the update step never shadows its old ledger.
//   node .playdreams/scripts/migrations/release-ledger.mjs [--root <dir>]
// Prints what it moved, and, also when it moved long ago, which scripts of the project still name the old
// place. Exits 0, except on a failure
// in an update's trial (lib/update-step-exit.mjs).
import "../lib/script-run.mjs";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "../entrypoint.mjs";
import { scriptsNaming } from "../lib/old-ledger-readers.mjs";
import { migrateLegacyLedger } from "../lib/release-ledger-migrate.mjs";
import { RELEASE_DIR } from "../lib/release-manifest.mjs";
import { stepExit } from "../lib/update-step-exit.mjs";

const P = "[release-ledger]";

/** → the lines to print. Never throws; a failure calls `onError`. */
export function run(root, { onError = () => {} } = {}) {
  try {
    const r = migrateLegacyLedger(root);
    const lines = [];
    if (r.moved.length) {
      lines.push(
        `${P} moved ${r.files} file(s) from .playdreams/var/dani/ to ${RELEASE_DIR}/${r.merged ? " (ledgers merged)" : ""}. Nothing was lost: git shows them as deleted there and new here until you commit both`,
      );
    }
    if (r.moved.length || existsSync(join(root, RELEASE_DIR)))
      for (const f of scriptsNaming(root))
        lines.push(
          `${P} ${f} still names the old place of the publish ledger. It is your project's file, so it was not changed: point it to ${RELEASE_DIR}/`,
        );
    for (const k of r.kept)
      lines.push(`${P} kept ${k}: the new home already holds that snapshot id`);
    return lines;
  } catch (e) {
    onError(e);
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
  let failed = false;
  const onError = () => {
    failed = true;
  };
  const lines = run(root, { onError });
  if (lines.length) console.log(lines.join("\n"));
  process.exit(stepExit(failed));
}
