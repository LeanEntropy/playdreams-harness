// The project's video settings in .playdreams/config.json — today one key, video.wanProvider (which
// host serves Wan 2.2 when both provider keys are present). Not a spend limit, so the budget guard
// and its lock do not apply; the Settings page writes it through writeVideoSettings only, which
// keeps every other key, the file's indent and its trailing newline (atomic temp + rename).
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_REL } from "./budget-settings.mjs";
import {
  resolveWanProvider,
  WAN_PROVIDER_IDS,
  WAN_PROVIDERS,
} from "./video-providers/wan-select.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

function readRaw(repoRoot) {
  let text = null;
  try {
    text = readFileSync(join(repoRoot, CONFIG_REL), "utf8");
    return { text, cfg: JSON.parse(text) };
  } catch {
    return { text, cfg: null };
  }
}

/** The configured Wan provider id, or null when unset or invalid. */
export function readWanProviderSetting(repoRoot) {
  const v = readRaw(repoRoot).cfg?.video?.wanProvider;
  return WAN_PROVIDER_IDS.includes(v) ? v : null;
}

/** What the Settings page shows: each provider's key presence, the setting and the one in use. */
export function describeVideoSettings(repoRoot, secretsPresent = {}) {
  const setting = readWanProviderSetting(repoRoot);
  return {
    model: "Wan 2.2",
    setting,
    resolved: resolveWanProvider({ secretsPresent, setting }),
    providers: WAN_PROVIDER_IDS.map((id) => ({
      id,
      label: WAN_PROVIDERS[id].label,
      keyEnv: WAN_PROVIDERS[id].keyEnv,
      keyPresent: Boolean(secretsPresent?.[id]),
    })),
  };
}

/** Write video.wanProvider (a provider id, or null to clear it). Returns { before, after }. */
export function writeWanProviderSetting(repoRoot, value) {
  if (value !== null && !WAN_PROVIDER_IDS.includes(value))
    throw fail(
      400,
      "BAD_VALUE",
      `wanProvider must be one of ${WAN_PROVIDER_IDS.join(", ")} or null`,
    );
  const { text, cfg } = readRaw(repoRoot);
  if (text !== null && cfg === null)
    throw fail(409, "BAD_CONFIG", `${CONFIG_REL} does not parse: fix it by hand first`);
  const video = { ...(cfg?.video ?? {}) };
  const before = video.wanProvider ?? null;
  if (value === null) delete video.wanProvider;
  else video.wanProvider = value;
  const next = { ...(cfg ?? {}), video };
  const indent = /\n([ \t]+)"/.exec(text ?? "")?.[1] ?? "  ";
  const eol = (text ?? "\n").includes("\r\n") ? "\r\n" : "\n";
  let body = JSON.stringify(next, null, indent);
  if (eol === "\r\n") body = body.replace(/\n/g, "\r\n");
  const file = join(repoRoot, CONFIG_REL);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text === null || /\r?\n$/.test(text) ? `${body}${eol}` : body);
  renameSync(tmp, file);
  return { before, after: value };
}
