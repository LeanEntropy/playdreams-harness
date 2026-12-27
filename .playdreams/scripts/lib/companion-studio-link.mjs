// The Art Studio line a standalone Companion prints. The Companion never holds the host lock, so it
// never mints the studio token (one studio per repository: a fresh token would break every tab and
// link of the running Studio). It only looks whether a host runs, and says how to open a tab. It prints
// no link with the key in it: that would stay in terminal logs and browser history, on disk, where any
// program of this user can read it, and it would work for as long as the Studio runs.
import { probeHostLock } from "../playdreams-mcp/studio-host-lock.mjs";
import { studioRunRoot } from "../sprite-studio-paths.mjs";

const OPEN = "open it with node .playdreams/scripts/studio.mjs open";
export const NO_STUDIO_LINE = `[companion] art studio: not running; ${OPEN}`;
export const STUDIO_LINE = `[companion] art studio: running; ${OPEN}`;

export async function studioLinkLine(root) {
  try {
    return (await probeHostLock(studioRunRoot(root))) ? STUDIO_LINE : NO_STUDIO_LINE;
  } catch {
    return NO_STUDIO_LINE;
  }
}
