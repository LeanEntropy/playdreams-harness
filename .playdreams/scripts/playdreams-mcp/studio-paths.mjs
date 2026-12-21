// Every path the studio host keeps, containment-checked against the studio home (the launch root
// until SHARED_STUDIO flips). The host dir is gitignored by the `**/.playdreams/var/state/` rule;
// the link token is the Sprite Studio session token (minted by ensureSessionToken, mode 0600,
// gitignore-gated) and is written only by the host-lock holder.
import { join } from "node:path";
import { STUDIO_DIR_REL } from "../lib/studio-host-live.mjs";
import { INBOX_INDEX_REL } from "../lib/studio-inbox-context.mjs";
import { assertContained } from "../sprite-studio-ids.mjs";
import { STORE_REL, studioRunRoot } from "../sprite-studio-paths.mjs";

export const STUDIO_REL = STUDIO_DIR_REL;

/**
 * homePaths(home) → { home, dir, linkToken, hostFile, lockPortFile, chatDir, transcript, messages,
 * linkKeys, inboxIndex } for an already-resolved studio home (taken literally).
 */
export function homePaths(home) {
  const inHome = (p) => assertContained(home, p);
  const dir = inHome(join(home, STUDIO_REL));
  return {
    home,
    dir,
    // the same leaf sprite-studio-paths.paths(store).sessionToken names (that helper needs the store to exist)
    linkToken: inHome(join(home, STORE_REL, "session-token")),
    // { protocol, nonce, url, port, pid, ... } of the host-lock holder; written only by it.
    hostFile: inHome(join(dir, "host.json")),
    // An optional operator override of the derived lock port; read-only to the Studio.
    lockPortFile: inHome(join(dir, "lock-port")),
    chatDir: inHome(join(dir, "chat")),
    transcript: inHome(join(dir, "chat", "transcript.jsonl")),
    messages: inHome(join(dir, "chat", "messages.jsonl")),
    // sha256 of each link process's key, by linkId (link-keys.mjs): hashes only, never a key.
    linkKeys: inHome(join(dir, "chat", "link-keys.json")),
    inboxIndex: inHome(join(home, INBOX_INDEX_REL)),
  };
}

/** studioPaths(root, { shared }) → homePaths of the studio home `root` resolves to. */
export function studioPaths(root, opts) {
  return homePaths(studioRunRoot(root, opts));
}
