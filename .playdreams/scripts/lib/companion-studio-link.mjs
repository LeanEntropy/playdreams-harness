// The Art Studio link a standalone Companion prints. The Companion never holds the host lock, so it
// never mints the studio token (one studio per repository: a fresh token would break every tab and
// link of the running Studio). It attaches read-only to the lock holder, if one runs, and prints
// that host's own link; otherwise it says how to open the Studio.
import { attachToHost, probeHostLock } from "../playdreams-mcp/studio-host-lock.mjs";
import { oneShotUrl } from "../sprite-studio-auth.mjs";
import { studioRunRoot } from "../sprite-studio-paths.mjs";

export const NO_STUDIO_LINE =
  "[companion] art studio: not running; open it with node .playdreams/scripts/studio.mjs open";

/** `[companion] art studio <the host's link>` when a Studio host runs for `root`, else NO_STUDIO_LINE. */
export async function studioLinkLine(root, { waitMs = 3000 } = {}) {
  try {
    const home = studioRunRoot(root);
    const holder = await probeHostLock(home);
    if (!holder) return NO_STUDIO_LINE;
    const host = await attachToHost(home, holder, { waitMs, acquire: false });
    return host?.token
      ? `[companion] art studio ${oneShotUrl(host.port, host.token)}`
      : NO_STUDIO_LINE;
  } catch {
    return NO_STUDIO_LINE;
  }
}
