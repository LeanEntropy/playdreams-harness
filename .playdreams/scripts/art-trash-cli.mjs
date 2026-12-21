// `art-studio.mjs trash list | restore <trashId> [--workdir <dir>] | empty --yes` (plan 2026-11-20
// §7). Restore writes into the entry's original checkout, or into --workdir when named; empty is
// the owner's explicit action and needs --yes.
import { resolve } from "node:path";
import { emptyTrash, listTrash, restoreTrash } from "./art-delete.mjs";
import { resolveWriteTarget } from "./art-write-root.mjs";

const USAGE =
  "usage: art-studio.mjs trash list | restore <trashId> [--workdir <dir>] | empty --yes\n";

/** → exit code. `o` is art-studio's parsed argv after `trash`. */
export function trashCmd(o, { cwd, home, stdout, stderr }) {
  const [sub, id] = o._;
  const out = (v) => {
    stdout(`${JSON.stringify(v, null, 2)}\n`);
    return 0;
  };
  if (sub === "list") return out(listTrash(home));
  if (sub === "restore") {
    if (!id) {
      stderr(USAGE);
      return 1;
    }
    const target = o.workdir
      ? resolveWriteTarget(home, { workdir: resolve(cwd, o.workdir) })
      : null;
    return out(restoreTrash(home, id, target));
  }
  if (sub === "empty") {
    if (o.yes !== true) {
      stderr("[art-studio] trash empty removes every trash entry for good: pass --yes\n");
      return 1;
    }
    return out(emptyTrash(home, { confirm: true }));
  }
  stderr(USAGE);
  return 2;
}
