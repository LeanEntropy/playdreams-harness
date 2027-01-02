import "./lib/script-run.mjs";
// Owned-process leases (lib/proc-lease.mjs): list them, or close the ones the harness still owns.
//
//   node .playdreams/scripts/proc-lease.mjs list [--kind <k>]
//   node .playdreams/scripts/proc-lease.mjs close --owned-only [--kind <k>]
//
// `close` kills only a process whose identity still matches its lease; a reused pid (not-ours) or an
// unreadable identity (unverifiable) is reported and left alone. Prints JSON.
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeOwned, listLeases } from "./lib/proc-lease.mjs";
import { EXIT } from "./verdict.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const USAGE = "usage: proc-lease.mjs list [--kind <k>] | close --owned-only [--kind <k>]";

export async function main(argv, { root = ROOT, out = console.log, err = console.error } = {}) {
  const [cmd, ...rest] = argv;
  const ki = rest.indexOf("--kind");
  const kind = ki >= 0 ? rest[ki + 1] : undefined;
  if (ki >= 0 && !kind) {
    err(USAGE);
    return EXIT.unverifiable; // bad arguments: nothing was decided
  }
  if (cmd === "list") {
    out(JSON.stringify(listLeases(root, { kind }), null, 2));
    return EXIT.pass;
  }
  if (cmd === "close") {
    if (!rest.includes("--owned-only")) {
      err("close needs --owned-only: cleanup kills only processes the harness started.");
      return EXIT.unverifiable; // bad arguments: nothing was decided
    }
    out(JSON.stringify(await closeOwned(root, { kind }), null, 2));
    return EXIT.pass;
  }
  err(USAGE);
  return EXIT.unverifiable;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  main(process.argv.slice(2)).then((code) => process.exit(code));
