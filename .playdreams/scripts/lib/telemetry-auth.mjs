// Which credential a central upload carries. The user's PD key (PLAYDREAMS_MCP_TOKEN, through the
// harness's one resolver: OS env, project .env layers, the publisher file, the user key file) is the
// Bearer; the collector verifies it with pd-auth. With no PD key, the legacy shared ingest key is
// used while the collector still accepts it. Once the collector answers 410 legacy-ingest-off, the
// rows stay local (the cursor never moves) and the sync says so ONCE, never as a failure.
// No value is ever logged here.
import { resolveEnv } from "./env-layers.mjs";
import { resolvePdKey } from "./pd-key-resolve.mjs";
import { recordSync } from "./telemetry-upload.mjs";

const quiet = (o) => resolveEnv({ ...o, warn: () => {} });

/** { bearer, kind: "pd" | "legacy" }. Never throws: a resolver failure falls back to legacy. */
export function ingestCredential(
  legacyKey,
  { root = ".", osEnv = process.env, resolve = resolvePdKey } = {},
) {
  try {
    const key = resolve({ root, osEnv, resolver: quiet }).key;
    if (key) return { bearer: key, kind: "pd" };
  } catch {
    /* fall through to the legacy key */
  }
  return { bearer: legacyKey, kind: "legacy" };
}

/** True when an upload error is the collector refusing the legacy key for good (HTTP 410). */
export const isLegacyOff = (err) => err?.status === 410;

/**
 * Note a legacy-off refusal: one log line the first time (recorded in last-sync.json as
 * `legacyOffTs`), silence afterwards. Never counted as an upload failure. Returns true if it logged.
 */
export function noteLegacyOff(root, last, log) {
  if (last?.legacyOffTs) return false;
  recordSync(root, { legacyOffTs: new Date().toISOString() });
  log(
    "the collector no longer accepts uploads without a PD key; telemetry stays on this machine. Sign in (pd-key.mjs connect) to resume uploads.",
  );
  return true;
}
