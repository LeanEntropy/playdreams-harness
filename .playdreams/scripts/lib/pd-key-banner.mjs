// The session banner's refused-key line (sign-in plan §9). A project with no key is fine (the
// PlayDreams services start on a free trial) and a trial is never mentioned here: the agent's
// once-per-session mention is the only trial reminder outside the Studio. The one line left is a
// refused key: the key file's `refused: {reason, key_id}` record names a key pd-auth refused, and
// the line shows only while that same key is still the one in use. Local reads only — no network,
// no spawn. Silent otherwise, and whenever the check cannot run.
import { keyFilePath, keyIdOf, readKeyFile } from "./pd-key-file.mjs";
import { resolvePdKey } from "./pd-key-resolve.mjs";

const REFUSED = new Set(["rotated", "unknown-key", "revoked"]);

/** The `[sign-in]` refused-key line, or "". */
export function signInBannerLine(root, { env = process.env, keyFile = keyFilePath({ env }) } = {}) {
  try {
    const refused = readKeyFile(keyFile)?.refused;
    if (!refused || !REFUSED.has(refused.reason)) return "";
    const { key } = resolvePdKey({ root, osEnv: env, keyFile });
    if (!key || keyIdOf(key) !== refused.key_id) return "";
    return `[sign-in] PlayDreams refused your key (${refused.reason}), so the hosted services are using offline copies. Sign in again with Google or GitHub: the Keys page or say 'sign me in'.`;
  } catch {
    return "";
  }
}
