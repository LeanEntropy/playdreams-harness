// The Keys page schema, DERIVED rather than a second registry: key names and classes from
// env-keys.mjs, one-line descriptions from the comment block above each key in the `.env*.example`
// templates, and a small KIND map for value checks. Validation messages name the key and the rule,
// never the value. A name the registry does not know is `unclassified` and counts as secret.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { defaultOf, formatDefault } from "./env-defaults.mjs";
import { keyLinkOf } from "./env-key-links.mjs";
import { classOf, isClientExposed, isSecretKey, KEY_LISTS } from "./env-keys.mjs";

/** An env key name the editor accepts. */
export const KEY_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
export const MAX_VALUE = 16 * 1024;
export const EXAMPLE_FILES = Object.freeze([".env.example", ".env.publisher.example"]);

const REGISTERED = new Set(Object.values(KEY_LISTS).flat());
export const isRegistered = (key) => REGISTERED.has(key);
// The ONLY keys whose values the Keys page shows in full (through the page-key `display` body only,
// env-display.mjs; no tool reads it): paths, ports, switches, numbers, model names, IDs and the plain
// service URLs (a URL with userinfo or a query is still never shown). An ALLOWLIST: a key registered
// later is hidden until it is added here on purpose. PUBLISHER_ENV_FILE is deliberately absent (the
// page names the publisher file by status, never by path), and so is UNITY_MCP_URL (its bridge may
// carry a token).
export const SHOWN_VALUE_KEYS = Object.freeze([
  "GODOT_BIN",
  "GODOT_EDITOR_PATH",
  "GODOT_EXPORT_TEMPLATES",
  "UNITY_EDITOR",
  "IOS_XCODEPROJ",
  "STORE_DEPLOY_TOOL_TIMEOUT_MS",
  "HARNESS_TELEMETRY",
  "PLAYDREAMS_SHARE_LESSONS",
  "PLAYDREAMS_REPORT_INSIGHTS",
  "PLAYDREAMS_PROJECT_ID",
  "PLAYDREAMS_SCREENSHOT_RETENTION",
  "PLAYDREAMS_FIX_BUDGET",
  "PLAYDREAMS_TEMPLATE_SCAN",
  "MCPWRAP_FORCE_CLI",
  "MCPWRAP_NO_REFLECTION",
  "MCPWRAP_NO_GATE",
  "MCPWRAP_BENCH",
  "MCPWRAP_MAX_OPS",
  "MCPWRAP_PROJECT_PATH",
  "PLAYDREAMS_TEMPLATES_URL",
  "PLAYDREAMS_UNITY_MCP_WRAP",
  "GOOGLE_PLAY_PACKAGE_NAME",
  "APPLE_ASC_ISSUER_ID",
  "APPLE_APP_BUNDLE_ID",
  "APPLE_TEAM_ID",
  "DASHSCOPE_API_BASE",
  "JEN_DEFAULT_ART_TOOL",
  "JEN_GEMINI_MODEL",
  "JEN_COMFYUI_URL",
  "JEN_GALLERY_ROOTS",
  "JEN_FIGMA_ENABLED",
  "JEN_TELEGRAM_ENABLED",
  "JEN_MONTHLY_BUDGET_USD",
  "JEN_APPROVAL_ABOVE_USD",
  "SPRITE_STUDIO_MAX_USD_PER_DAY",
  "SPRITE_STUDIO_MAX_USD_PER_RUN",
  "JEN_MODEL_MONTHLY_BUDGET_USD",
  "COMPANION_PORT",
  "COMPANION_LIFECYCLE_DAYS",
  "COMPANION_CLOUDFLARE_ENABLED",
  "COMPANION_CLOUDFLARE_ROUTER_PORT",
  "COMPANION_CLOUDFLARE_CLOUDFLARED",
  "COMPANION_CLOUDFLARE_SUBDOMAIN",
  "COMPANION_CLOUDFLARE_BASE_DOMAIN",
  "COMPANION_CLOUDFLARE_PUBLIC_URL",
  "COMPANION_CLOUDFLARE_REGISTRY",
  "COMPANION_CLOUDFLARE_TUNNEL",
  "COMPANION_CLOUDFLARE_R2_BUCKET",
  "PLAY_DEVELOPER_ID",
  "PLAY_STATS_BUCKET",
  "ADMOB_PUBLISHER_ID",
  "SLACK_DELIVERY_CHANNEL",
  "TELEGRAM_CHAT_ID",
  "ECONOMY_SHEETS_PARENT_ID",
  "ANDROID_SDK_ROOT",
  "ANDROID_HOME",
  "JAVA_HOME",
  "BUNDLETOOL_JAR",
  "GITLEAKS_BIN",
  "FASTLANE_ITUNES_TRANSPORTER_PATH",
  "FFMPEG_BIN",
  "BLENDER_BIN",
  "PYTHON",
  "PYTHON_BIN",
  // Paths to key files: the path is shown, the file it names stays on disk.
  "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
  "GA4_SERVICE_ACCOUNT_JSON",
  "APPLE_ASC_KEY_P8",
  "IOS_DIST_P12_PATH",
  "IOS_PROFILE_PATH",
  "GODOT_ANDROID_KEYSTORE_RELEASE_PATH",
  "GODOT_ANDROID_KEYSTORE_DEBUG_PATH",
  "PLAYDREAMS_MCP_TOKEN_FILE",
]);
const SHOWN = new Set(SHOWN_VALUE_KEYS);
// Belt and braces: a credential-sounding name is never shown, whatever the allowlist says, unless the
// registry types it as a path (APPLE_ASC_KEY_P8, a keystore path): a path is not a credential.
export const CREDENTIAL_NAME = /(PASSWORD|SECRET|TOKEN|KEY|_USER|AUTH|CREDENTIAL)/i;
const credentialNamed = (key) => CREDENTIAL_NAME.test(key) && kindOf(key) !== "path";
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** The key's value may be shown: allowlisted, registered, not a secret, no credential-ish name. */
export const isShownKey = (key) =>
  SHOWN.has(key) && isRegistered(key) && !isSecretKey(key) && !credentialNamed(key);

/** The value to show for `key`, or undefined. A URL with userinfo or a query is never shown. */
export function shownValue(key, value) {
  if (!isShownKey(key) || typeof value !== "string") return undefined;
  if (SCHEME.test(value)) {
    const authority = value.replace(SCHEME, "").split(/[/?#]/)[0];
    if (authority.includes("@") || /[?#]/.test(value)) return undefined;
  }
  return value;
}

const KIND_RULES = [
  [/_BASE64$/, "base64"],
  [/_PORT$/, "port"],
  [/_(MS|DAYS|MAX_OPS)$/, "int"],
  [/_USD(_PER_\w+)?$|^SPRITE_STUDIO_MAX_USD_/, "number"],
  [
    /_(ENABLED)$|^MCPWRAP_(FORCE_CLI|NO_REFLECTION|NO_GATE|BENCH)$|^PLAYDREAMS_(SHARE_LESSONS|REPORT_INSIGHTS)$/,
    "bool",
  ],
  [/_(URL|URL_BASE|API_BASE)$/, "url"],
  [
    /_(BIN|PATH|HOME|ROOT|DIR|JAR|TEMPLATES|XCODEPROJ|CLOUDFLARED|SERVICE_ACCOUNT_JSON)$|^(PYTHON|UNITY_EDITOR|PLAYDREAMS_MCP_TOKEN_FILE|APPLE_ASC_KEY_P8)$/,
    "path",
  ],
];

/** The value kind a key takes: path, int, number, port, bool, url, base64, or token (default). */
export function kindOf(key) {
  if (!isRegistered(key) || isSecretKey(key)) {
    const base64 = /_BASE64$/.test(key);
    return base64 ? "base64" : "token";
  }
  for (const [re, kind] of KIND_RULES) if (re.test(key)) return kind;
  return "token";
}

const CHECKS = {
  int: [/^\d{1,15}$/, "must be a whole number"],
  number: [/^\d{1,12}(\.\d{1,6})?$/, "must be a number"],
  port: [/^\d{1,5}$/, "must be a port number (1-65535)"],
  bool: [/^(true|false|1|0|yes|no|on|off)$/i, "must be true or false"],
  url: [/^https?:\/\/\S+$/i, "must be an http(s) URL"],
  base64: [/^[A-Za-z0-9+/=_-]+$/, "must be base64 text"],
};

/** null when `value` is acceptable for `key`, else { code, message } naming the key only. */
export function validateValue(key, value) {
  const bad = (message) => ({ code: "BAD_VALUE", message: `${key}: ${message}` });
  if (typeof value !== "string") return bad("the value must be text");
  if (value.length > MAX_VALUE) return bad("the value is longer than 16 KB");
  if (/[\r\n\0]/.test(value)) return bad("the value must be one line (no line breaks)");
  const kind = kindOf(key);
  const check = CHECKS[kind];
  if (value !== "" && check && !check[0].test(value)) return bad(check[1]);
  if (kind === "port" && value !== "" && (Number(value) < 1 || Number(value) > 65535))
    return bad(CHECKS.port[1]);
  return null;
}

// Keys whose template comment is the file's own header, not a description of the key.
const FIXED = {
  PUBLISHER_ENV_FILE:
    "Absolute path of the studio-wide publisher file. Set it up in the Publisher tab.",
};

// A plain-words line the Keys page shows under a key's name, in full (the description is cut to
// one line). Only the keys a person must decide on themselves get one.
export const INSIGHTS_HINT =
  "Reports harness bugs and technical problems automatically. Your game's files are never sent.";
const HINTS = { PLAYDREAMS_REPORT_INSIGHTS: INSIGHTS_HINT };

const ASSIGN = /^\s*#?\s*([A-Z_][A-Z0-9_]*)\s*=/;
const RULE = /^#\s*(-{3}|#{3,})/;

/**
 * Descriptions from one template's text: key -> the first sentence of the comment block above it.
 * Consecutive keys under one block share it. A separator or blank line ends a block.
 */
export function descriptionsFromText(text) {
  const out = new Map();
  let block = [];
  let shared = "";
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    const m = ASSIGN.exec(line);
    if (m) {
      if (block.length) shared = firstSentence(block.join(" "));
      if (shared && !out.has(m[1])) out.set(m[1], shared);
      block = [];
    } else if (!line || RULE.test(line)) {
      block = [];
      shared = "";
    } else if (line.startsWith("#")) {
      const t = line.replace(/^#+\s?/, "").trim();
      if (t) block.push(t);
    }
  }
  return out;
}

function firstSentence(s) {
  const t = s.replace(/\s+/g, " ").trim();
  const end = t.search(/\.(\s|$)/);
  const one = end > 0 ? t.slice(0, end + 1) : t;
  return one.length > 200 ? `${one.slice(0, 197)}...` : one;
}

/** Every description from the templates found under `roots` (first root that has a key wins). */
export function loadDescriptions(roots, fs = nodeFs) {
  const out = new Map();
  for (const root of roots.filter(Boolean))
    for (const name of EXAMPLE_FILES) {
      let text;
      try {
        text = fs.readFileSync(nodePath.join(root, name), "utf8");
      } catch {
        continue;
      }
      for (const [k, d] of descriptionsFromText(text)) if (!out.has(k)) out.set(k, d);
    }
  return out;
}

/** The catalogue entry for one key: names, class, flags and the description. Never a value. */
export function entryOf(key, descriptions = new Map()) {
  const cls = classOf(key);
  const secret = isSecretKey(key);
  const kind = kindOf(key);
  const def = secret ? null : defaultOf(key);
  return {
    key,
    class: cls,
    // secret: entered in a masked input. showValue: the catalogue field the views obey.
    secret: !isRegistered(key) || isSecretKey(key) || credentialNamed(key),
    showValue: isShownKey(key),
    kind,
    clientExposed: isClientExposed(key),
    // The code's value when the key is unset (env-defaults.mjs); a constant, never a user's value.
    default: def,
    // The same default written for the page by kind ($5.00, on / off); null for a secret.
    defaultText: formatDefault(key, kind, def),
    // The provider page that creates this secret (env-key-links.mjs); null for every other key.
    keyUrl: secret ? keyLinkOf(key) : null,
    description:
      FIXED[key] ?? descriptions.get(key) ?? (cls === "unclassified" ? "Added by hand." : ""),
    ...(HINTS[key] ? { hint: HINTS[key] } : {}),
  };
}
