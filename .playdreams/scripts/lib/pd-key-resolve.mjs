// PLAYDREAMS_MCP_TOKEN in the OD-12 order, first PD key wins: OS env -> project .env layers (incl.
// .env.local and the main checkout's) -> publisher file -> the user key file. Every source is checked
// on its own, so a legacy (non-pdk_) value in an earlier source never hides a PD key in a later one.
// The first non-key value is reported as `legacy`. No network call; no value is ever logged here.
import { EnvConfigError, resolveEnv } from "./env-layers.mjs";
import { isPdKey, keyFilePath, PD_KEY_VAR, readKeyFile } from "./pd-key-file.mjs";

const blank = (v) => v === undefined || v === null || String(v).trim() === "";

function layerSource(name) {
  if (/^(main-project|project|fallback)/.test(name)) return ".env";
  if (name === "publisher") return "publisher";
  return null; // "os" was checked first
}

export function resolvePdKey({
  root,
  osEnv = process.env,
  resolver = resolveEnv,
  keyFile = keyFilePath({ env: osEnv }),
} = {}) {
  const out = { key: null, source: null, legacy: null, legacySource: null, error: null };
  const take = (value, source) => {
    if (blank(value)) return;
    if (isPdKey(value)) {
      if (!out.key) {
        out.key = value;
        out.source = source;
      }
    } else if (out.legacy === null && source !== "user-file") {
      out.legacy = value;
      out.legacySource = source;
    }
  };
  take(osEnv?.[PD_KEY_VAR], "env");
  if (!out.key) {
    try {
      for (const { layer, value } of resolver({ root, osEnv }).valuesOf(PD_KEY_VAR)) {
        const source = layerSource(layer);
        if (source) take(value, source);
      }
    } catch (e) {
      if (!(e instanceof EnvConfigError)) throw e;
      out.error = e.message;
    }
  }
  if (!out.key) take(readKeyFile(keyFile)?.key, "user-file");
  return out;
}

// PD key only: legacy tokens never covered templates.
export function templatesToken({ root = process.cwd(), osEnv = process.env } = {}) {
  return resolvePdKey({ root, osEnv }).key ?? undefined;
}
