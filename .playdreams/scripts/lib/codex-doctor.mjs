// What the Codex review wrapper reads off `codex doctor` (a diagnostic: no model call, no tokens),
// and the execution settings it pins. Pure parsing; the one spawn lives in codex-review-launch.mjs.
//
// SANDBOX BACKEND: only a KNOWN enabled backend name counts as enabled. A name this file does not
// recognise is "unknown", never enabled, so a new or renamed value can never wave a run through as
// sandboxed (codex integration plan §2.6). Windows has no confirmed sandbox at all until the staged
// Windows sandbox work proves one (plan Phase 6), whatever doctor prints.
//
// AUTH MODE: reported with every run so the owner knows which bill a review lands on (ChatGPT plan
// or API key). Only the MODE is read — never a token, a key or a path to one.
import { versionBelow } from "./codex-resolve.mjs";

export const KNOWN_ENABLED_BACKENDS = ["seatbelt", "landlock", "bubblewrap", "bwrap"];
export const KNOWN_DISABLED_BACKENDS = ["disabled", "none", "unavailable", "off"];

/** The statement made before every unsandboxed run, by Claude when proposing it and by the wrapper. */
export const PERMISSION_TEXT =
  "Codex will run as you with full access: it can read any file you can (including `.env`, " +
  "credentials and SSH keys), write anywhere, and use the network. The harness detects some " +
  "repository changes afterwards; it cannot prevent them.";

/** "enabled" | "disabled" | "unknown" (a name we do not know) | null (no backend line / no doctor). */
export function backendState(doctorText) {
  if (doctorText == null) return null;
  const m = String(doctorText).match(/sandbox\s+backend\s+([^\s]+)/i);
  if (!m) return null;
  const name = m[1].toLowerCase();
  if (KNOWN_ENABLED_BACKENDS.includes(name)) return "enabled";
  if (KNOWN_DISABLED_BACKENDS.includes(name)) return "disabled";
  return "unknown";
}

/**
 * The auth mode doctor reports: { mode: "chatgpt" | "apikey" | <other> | "unknown", apiKeyEnv }.
 * `apiKeyEnv` is only whether OPENAI_API_KEY is SET in the environment the codex child inherits
 * (it is the one secret that child keeps) — its value is never read.
 */
export function authMode(doctorText, env = process.env) {
  const t = String(doctorText ?? "");
  const m = /^\s*(?:stored\s+)?auth\s+mode\s+([A-Za-z][\w-]*)\s*$/im.exec(t);
  const raw = m ? m[1].toLowerCase() : null;
  const mode = raw === null ? "unknown" : /^(?:api[-_]?key|apikey)$/.test(raw) ? "apikey" : raw;
  return { mode, apiKeyEnv: typeof env.OPENAI_API_KEY === "string" && env.OPENAI_API_KEY !== "" };
}

export function authText(a) {
  if (!a) return "unknown (codex doctor not read)";
  const what =
    a.mode === "chatgpt"
      ? "ChatGPT login (plan allowance)"
      : a.mode === "apikey"
        ? "API key (billed per token)"
        : a.mode === "unknown"
          ? "unknown (codex doctor did not say)"
          : a.mode;
  return `${what}${a.apiKeyEnv ? "; OPENAI_API_KEY is set in the environment codex inherits" : ""}`;
}

// PINNED EXECUTION SETTINGS, confirmed on codex-cli 0.164.0 without a model call:
//   --ignore-user-config      `codex exec --help`: "Do not load $CODEX_HOME/config.toml; auth still
//                             uses CODEX_HOME" — inherited profiles, providers and a stale default
//                             model cannot change the run; the login is kept.
//   --disable fast_mode       `codex --disable fast_mode --disable ultrafast_mode features list`
//   --disable ultrafast_mode  shows both false; an unknown feature name is a hard error, which is why
//                             the pins are gated on the version they were confirmed on.
// NOT pinned: `service_tier`. The key exists, but `codex doctor` accepts any value for it, so no
// value can be confirmed without a paid run.
export const PINNED_SINCE = "0.164.0";
export const PINNED_ARGS = [
  "--ignore-user-config",
  "--disable",
  "fast_mode",
  "--disable",
  "ultrafast_mode",
];

/** The pins for a resolved CLI version; none when the version is unknown or older. */
export function pinnedArgs(cliVersion) {
  if (!cliVersion || versionBelow(cliVersion, PINNED_SINCE)) return [];
  return [...PINNED_ARGS];
}
