// Is this module the process entrypoint? The naive guard
//   import.meta.url === pathToFileURL(process.argv[1]).href
// is FALSE when the script is launched through a symlinked path: Node resolves the main module's
// import.meta.url to its realpath while argv[1] keeps the literal path (macOS /tmp and /var,
// symlinked checkouts). A hook guarded that way exits 0 having done nothing — a silently disabled
// gate. Compare realpaths instead. Node built-ins only: every hook imports this.
import "./lib/script-run.mjs";
import "./lib/dev-repo-stop-off.mjs"; // project Stop hooks exit 0 here in the harness dev repo
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function canonical(p, platform) {
  let out;
  try {
    out = realpathSync(p);
  } catch {
    out = resolve(p);
  }
  return platform === "win32" ? out.toLowerCase() : out;
}

/** True when `metaUrl` (pass `import.meta.url`) names the same file as `entry`. Never throws. */
export function isEntrypoint(metaUrl, entry = process.argv[1], platform = process.platform) {
  if (!metaUrl || !entry) return false;
  try {
    return canonical(fileURLToPath(metaUrl), platform) === canonical(entry, platform);
  } catch {
    return false;
  }
}
