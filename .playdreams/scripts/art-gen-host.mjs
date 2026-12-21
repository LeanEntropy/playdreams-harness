// art-gen's two backends: the running studio host (only for a job that needs the approval card),
// and the in-process studio context every headless run uses. art-gen never takes the host lock:
// it only attaches to a holder that is already there.
import { createLinkClient } from "./playdreams-mcp/link-client.mjs";
import { attachToHost, newLinkId, probeHostLock } from "./playdreams-mcp/studio-host.mjs";
import { readBranch } from "./playdreams-mcp/studio-runtime.mjs";
import { studioRunRoot } from "./sprite-studio-paths.mjs";

/** The live studio host for `root` as a registered link client, or null when none answers. */
export async function connectHost(root, { fetchImpl = fetch, waitMs = 3000 } = {}) {
  const home = studioRunRoot(root);
  const holder = await probeHostLock(home);
  if (!holder) return null;
  const host = await attachToHost(home, holder, { waitMs, acquire: false }).catch(() => null);
  if (!host) return null;
  const client = createLinkClient({
    port: host.port,
    token: host.token,
    generation: host.nonce,
    link: {
      linkId: newLinkId(),
      pid: process.pid,
      client: "art-gen",
      branch: readBranch(root),
      startedAt: new Date().toISOString(),
      session: null,
      channel: false,
    },
    fetchImpl,
  });
  await client.register();
  return client;
}

/**
 * The in-process studio deps ({ studio }) for `root`: the one store in the studio home, mounted
 * WITHOUT a session token. Minting one is the host-lock holder's job alone; a headless run that
 * minted would break every link and tab of a running Studio (the store is shared by every checkout).
 */
export async function localStudioDeps(root) {
  const { localDeps } = await import("./playdreams-mcp/local-actions.mjs");
  return localDeps(root);
}
