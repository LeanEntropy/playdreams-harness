// The env key registry: every config key the harness knows, which FILE it belongs in, and whether it
// is a credential. DATA plus pure lookups (no fs, no process.env), so every env module can import it.
// CLASS answers "where does this live": publisher (identical for every game a studio ships), project
// (one game), machine (one computer). SECRET is orthogonal to class: a credential of ANY class, which
// lib/env-child.mjs removes from every child process that did not ask for it by name.

const PUBLISHER = [
  // Google Play developer account, Apple team
  "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
  "PLAY_DEVELOPER_ID",
  "PLAY_STATS_BUCKET",
  "APPLE_ASC_KEY_ID",
  "APPLE_ASC_ISSUER_ID",
  "APPLE_ASC_KEY_P8",
  "APPLE_ASC_KEY_P8_BASE64",
  "APPLE_TEAM_ID",
  "IOS_DIST_P12_PATH",
  "IOS_DIST_P12_PASSWORD",
  "IOS_DIST_P12_BASE64",
  // Slack, AdMob publisher account, studio analytics credential
  "SLACK_BOT_TOKEN",
  "SLACK_DELIVERY_CHANNEL",
  "ADMOB_PUBLISHER_ID",
  "ADMOB_OAUTH_CLIENT_ID",
  "ADMOB_OAUTH_CLIENT_SECRET",
  "ADMOB_REFRESH_TOKEN",
  "GA4_SERVICE_ACCOUNT_JSON",
  // AI, design, notifications
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "ELEVEN_LABS_KEY",
  "TRIPO_API_KEY",
  "MESHY_API_KEY",
  "RUNCOMFY_TOKEN",
  "RUNCOMFY_TOKEN_1",
  "RUNCOMFY_TOKEN_2",
  "DASHSCOPE_API_KEY",
  "FIGMA_PAT",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "DASHSCOPE_API_BASE",
  // Market data (civcharts.com store charts; lib/civcharts-client.mjs)
  "CIVCHARTS_API_KEY",
  // Shared PlayDreams infrastructure and the Companion hosting account
  "PLAYDREAMS_MCP_TOKEN",
  "PLAYDREAMS_TEMPLATES_URL",
  "COMPANION_CLOUDFLARE_BASE_DOMAIN",
  "COMPANION_CLOUDFLARE_TUNNEL",
  "COMPANION_CLOUDFLARE_R2_BUCKET",
  "COMPANION_CLOUDFLARE_ROUTER_PORT",
  "COMPANION_CLOUDFLARE_REGISTRY",
  // The owner-only report key, and the two DEPRECATED telemetry flags (still read as aliases of
  // the per-project HARNESS_TELEMETRY switch by lib/telemetry-switch.mjs)
  "HARNESS_TELEMETRY_COLLECTION",
  "HARNESS_TELEMETRY_AUTOSEND",
  "HARNESS_TELEMETRY_REPORT_KEY",
  // The owner-only pd-auth admin bearer (the maintainer's pd-admin.mjs CLI)
  "PD_ADMIN_KEY",
];

const PROJECT = [
  "PUBLISHER_ENV_FILE",
  // The three independent sharing switches (usage telemetry, agent lessons, harness insights): per
  // project here, or machine-wide as an OS environment variable
  "HARNESS_TELEMETRY",
  "PLAYDREAMS_SHARE_LESSONS",
  "PLAYDREAMS_REPORT_INSIGHTS",
  // The id uploads name this project by instead of the random one (lib/telemetry-ids.mjs)
  "PLAYDREAMS_PROJECT_ID",
  // How many captures a capture runner keeps (lib/screenshot-retention.mjs); 0 / off keeps all
  "PLAYDREAMS_SCREENSHOT_RETENTION",
  // Owner controls read from the project's own env files only (lib/owner-env.mjs, fix-budget.mjs)
  "PLAYDREAMS_FIX_BUDGET",
  "PLAYDREAMS_TEMPLATE_SCAN",
  // Store identity and per-app signing material
  "GOOGLE_PLAY_PACKAGE_NAME",
  "APPLE_APP_BUNDLE_ID",
  "IOS_XCODEPROJ",
  "IOS_PROFILE_PATH",
  "IOS_PROFILE_BASE64",
  "APPLE_PROVISIONING_PROFILE_UUID_RELEASE",
  "APPLE_PROVISIONING_PROFILE_UUID_DEBUG",
  "GOOGLE_SERVICE_INFO_PLIST_BASE64",
  "GAMEANALYTICS_IOS_SECRETS_TRES_BASE64",
  "MATCH_KEYCHAIN_NAME",
  "GA4_PROPERTY_ID",
  "ECONOMY_SHEETS_PARENT_ID",
  "STORE_DEPLOY_TOOL_TIMEOUT_MS",
  "IOS_REQUIRED_FRAMEWORKS",
  // Engine
  "GODOT_BIN",
  "GODOT_EDITOR_PATH",
  "GODOT_EXPORT_TEMPLATES",
  "GODOT_ANDROID_KEYSTORE_RELEASE_PATH",
  "GODOT_ANDROID_KEYSTORE_RELEASE_USER",
  "GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD",
  "UNITY_MCP_URL",
  "UNITY_MCP_TOKEN",
  "PLAYDREAMS_UNITY_MCP_WRAP",
  "MCPWRAP_FORCE_CLI",
  "MCPWRAP_NO_REFLECTION",
  "MCPWRAP_NO_GATE",
  "MCPWRAP_BENCH",
  "MCPWRAP_MAX_OPS",
  "MCPWRAP_PROJECT_PATH",
  // Jen, Sprite Studio, Companion per game
  "JEN_DEFAULT_ART_TOOL",
  "JEN_BACKEND",
  "JEN_GEMINI_MODEL",
  "JEN_COMFYUI_URL",
  "JEN_FIGMA_ENABLED",
  "JEN_TELEGRAM_ENABLED",
  "JEN_MONTHLY_BUDGET_USD",
  "JEN_APPROVAL_ABOVE_USD",
  "JEN_FLATKEY_COLOR",
  "JEN_GALLERY_ROOTS",
  "SPRITE_STUDIO_MAX_USD_PER_DAY",
  "SPRITE_STUDIO_MAX_USD_PER_RUN",
  "JEN_MODEL_MONTHLY_BUDGET_USD",
  "COMPANION_PORT",
  "COMPANION_LIFECYCLE_DAYS",
  "COMPANION_CLOUDFLARE_ENABLED",
  "COMPANION_CLOUDFLARE_SUBDOMAIN",
  "COMPANION_CLOUDFLARE_PUBLIC_URL",
  // 3D Character Studio: Sketchfab as an asset source (project .env only; gates char_sketchfab_*)
  "SKETCHFAB_API_KEY",
];

const MACHINE = [
  "ANDROID_SDK_ROOT",
  "ANDROID_HOME",
  "JAVA_HOME",
  "BUNDLETOOL_JAR",
  "GITLEAKS_BIN",
  "FASTLANE_ITUNES_TRANSPORTER_PATH",
  "COMPANION_CLOUDFLARE_CLOUDFLARED",
  "FFMPEG_BIN",
  "BLENDER_BIN",
  "PYTHON",
  "PYTHON_BIN",
  "GODOT_ANDROID_KEYSTORE_DEBUG_PATH",
  "GODOT_ANDROID_KEYSTORE_DEBUG_USER",
  "GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD",
  // The Unity editor binary (unity-batch-compile.mjs) and the PD key file's path override
  // (pd-key-file.mjs): both name a file on this computer.
  "UNITY_EDITOR",
  "PLAYDREAMS_MCP_TOKEN_FILE",
];

export const KEY_LISTS = Object.freeze({
  publisher: Object.freeze(PUBLISHER),
  project: Object.freeze(PROJECT),
  machine: Object.freeze(MACHINE),
});

// Tokens, passwords and base64 credentials (key CONTENT) — of any class. A PATH to a key file is not
// a secret (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON, APPLE_ASC_KEY_P8, the keystore and .p12 paths): the
// file it names is. Path values still stay out of tool output (env-known-values guards path kind).
export const SECRET_KEYS = new Set([
  "APPLE_ASC_KEY_P8_BASE64",
  "IOS_DIST_P12_PASSWORD",
  "IOS_DIST_P12_BASE64",
  "IOS_PROFILE_BASE64",
  "GOOGLE_SERVICE_INFO_PLIST_BASE64",
  "GAMEANALYTICS_IOS_SECRETS_TRES_BASE64",
  "SLACK_BOT_TOKEN",
  "ADMOB_OAUTH_CLIENT_SECRET",
  "ADMOB_REFRESH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "ELEVEN_LABS_KEY",
  "TRIPO_API_KEY",
  "MESHY_API_KEY",
  "RUNCOMFY_TOKEN",
  "RUNCOMFY_TOKEN_1",
  "RUNCOMFY_TOKEN_2",
  "DASHSCOPE_API_KEY",
  "FIGMA_PAT",
  "TELEGRAM_BOT_TOKEN",
  "CIVCHARTS_API_KEY",
  "SKETCHFAB_API_KEY",
  "PLAYDREAMS_MCP_TOKEN",
  "HARNESS_TELEMETRY_REPORT_KEY",
  "PD_ADMIN_KEY",
  "GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD",
  "GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD",
  "UNITY_MCP_TOKEN",
]);

// Publisher keys a project may legitimately override (a per-game channel, a telemetry opt-out):
// set in both files, they are NOT reported as DUPLICATE.
export const OVERRIDABLE = Object.freeze([
  "SLACK_DELIVERY_CHANNEL",
  "TELEGRAM_CHAT_ID",
  "HARNESS_TELEMETRY_COLLECTION",
  "HARNESS_TELEMETRY_AUTOSEND",
  "CIVCHARTS_API_KEY",
]);

// Deprecated name → canonical name. Accepted indefinitely, with a stderr warning (OD4).
export const ALIASES = Object.freeze({
  RUNCOMFY_API_KEY: "RUNCOMFY_TOKEN",
  PLAY_PACKAGE_NAME: "GOOGLE_PLAY_PACKAGE_NAME",
  IOS_BUNDLE_ID: "APPLE_APP_BUNDLE_ID",
  ASC_KEY_ID: "APPLE_ASC_KEY_ID",
  ASC_ISSUER_ID: "APPLE_ASC_ISSUER_ID",
  ASC_KEY_P8_BASE64: "APPLE_ASC_KEY_P8_BASE64", // base64 CONTENT; APPLE_ASC_KEY_P8 is a PATH
  SLACK_BUILDS_CHANNEL: "SLACK_DELIVERY_CHANNEL",
});

// Names a bundler inlines into shipped client JavaScript. A publisher key never carries one.
export const CLIENT_PREFIXES = Object.freeze([
  "VITE_",
  "NEXT_PUBLIC_",
  "PUBLIC_",
  "REACT_APP_",
  "EXPO_PUBLIC_",
  "NUXT_PUBLIC_",
  "GATSBY_",
  "STORYBOOK_",
  "SNOWPACK_PUBLIC_",
]);

const CLASS_OF = new Map(
  Object.entries(KEY_LISTS).flatMap(([cls, keys]) => keys.map((k) => [k, cls])),
);

export const canonicalName = (key) => ALIASES[key] ?? key;
export const classOf = (key) => CLASS_OF.get(canonicalName(key)) ?? "unclassified";
export const isSecretKey = (key) => SECRET_KEYS.has(canonicalName(key));
export const isClientExposed = (key) => CLIENT_PREFIXES.some((p) => String(key).startsWith(p));
export const aliasesOf = (canonical) =>
  Object.keys(ALIASES).filter((old) => ALIASES[old] === canonical);

// Names (never values) of every key a publisher file supplied, carried IN the resolved env itself.
// Whoever copies resolved values into an env also copies this list, so a child spawned from that env
// without an explicit scrub set still loses unregistered publisher keys (fail-closed).
export const PUBLISHER_KEYS_MARKER = "PLAYDREAMS_PUBLISHER_KEYS";
export const markerNames = (env) =>
  String(env?.[PUBLISHER_KEYS_MARKER] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export function registryScrubNames() {
  const out = new Set([...SECRET_KEYS, ...KEY_LISTS.publisher]);
  for (const [old, canon] of Object.entries(ALIASES)) if (out.has(canon)) out.add(old);
  return out;
}

// One sentence naming the FILE a missing key belongs in. Never a value.
// Names files by ROLE, never by path (Keys plan G5): a script prints this to stderr, which the
// session reads. `root` is accepted for callers' sake; only whether a publisher file exists counts.
export function missingKeyMessage(key, { publisherFile = null } = {}) {
  const envFile = "the project .env (open the Keys page)";
  const cls = classOf(key);
  if (cls === "publisher")
    return publisherFile
      ? `${key} is not set — it is a PUBLISHER key: add it to the publisher file (open the Keys page)`
      : `${key} is not set — add it to ${envFile} (a studio-wide publisher file is optional; see _env-config.md)`;
  if (cls === "machine")
    return `${key} is not set — it is a MACHINE key: set it as an OS user environment variable (or in the project .env to override it for this project)`;
  return `${key} is not set — add it to ${envFile}`;
}
