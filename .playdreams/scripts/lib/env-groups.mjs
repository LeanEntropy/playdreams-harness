// The Keys page's group registry: which group (and sub-section) each env key NAME shows under, in
// the ORDER the page lists them. `.env.example` is the single source of that order: groups follow its
// sections and keys follow its lines (env-groups.test.mjs asserts the flattened registry equals the
// file's key order, so a reorder in one place fails until the other matches). Only keys that are in
// `.env.example` are rows, plus EXAMPLE_EXEMPT. Names only: class, secret flag, aliases and kinds stay
// in env-keys.mjs / env-catalogue.mjs, so there is one source per fact. DATA plus pure lookups (no
// fs, no process.env). A name the registry does not know is a Custom Parameter; PUBLISHER_ENV_FILE is
// shown only as the files strip's publisher status, never as a row.
import { canonicalName } from "./env-keys.mjs";

const sub = (label, keys) => Object.freeze({ label, keys: Object.freeze(keys) });

export const KEY_GROUPS = Object.freeze([
  Object.freeze({
    id: "playdreams",
    label: "PlayDreams",
    sub: Object.freeze([
      sub("", [
        "PLAYDREAMS_MCP_TOKEN",
        "PLAYDREAMS_MCP_TOKEN_FILE",
        "PLAYDREAMS_TEMPLATES_URL",
        "HARNESS_TELEMETRY",
        "PLAYDREAMS_SHARE_LESSONS",
        "PLAYDREAMS_REPORT_INSIGHTS",
        "PLAYDREAMS_SCREENSHOT_RETENTION",
        "PLAYDREAMS_FIX_BUDGET",
        "PLAYDREAMS_TEMPLATE_SCAN",
      ]),
    ]),
  }),
  Object.freeze({
    id: "engine",
    label: "Engine",
    sub: Object.freeze([
      sub("Godot and Blender", ["GODOT_BIN", "BLENDER_BIN", "GODOT_EXPORT_TEMPLATES"]),
      sub("Android", [
        "ANDROID_SDK_ROOT",
        "JAVA_HOME",
        "GODOT_ANDROID_KEYSTORE_DEBUG_PATH",
        "GODOT_ANDROID_KEYSTORE_DEBUG_USER",
        "GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD",
        "GODOT_ANDROID_KEYSTORE_RELEASE_PATH",
        "GODOT_ANDROID_KEYSTORE_RELEASE_USER",
        "GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD",
      ]),
      sub("Unity", [
        "UNITY_MCP_URL",
        "UNITY_MCP_TOKEN",
        "PLAYDREAMS_UNITY_MCP_WRAP",
        "MCPWRAP_FORCE_CLI",
        "MCPWRAP_NO_REFLECTION",
        "MCPWRAP_NO_GATE",
        "MCPWRAP_BENCH",
        "MCPWRAP_MAX_OPS",
        "MCPWRAP_PROJECT_PATH",
      ]),
    ]),
  }),
  Object.freeze({
    id: "platforms",
    label: "App stores",
    sub: Object.freeze([
      sub("Google Play", ["GOOGLE_PLAY_SERVICE_ACCOUNT_JSON", "GOOGLE_PLAY_PACKAGE_NAME"]),
      sub("Apple", [
        "APPLE_ASC_KEY_ID",
        "APPLE_ASC_ISSUER_ID",
        "APPLE_ASC_KEY_P8",
        "APPLE_APP_BUNDLE_ID",
        "APPLE_TEAM_ID",
        "IOS_DIST_P12_PATH",
        "IOS_DIST_P12_PASSWORD",
      ]),
    ]),
  }),
  Object.freeze({
    id: "ai",
    label: "AI models",
    sub: Object.freeze([
      sub("Art", [
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "RUNCOMFY_TOKEN",
        "RUNCOMFY_TOKEN_1",
        "RUNCOMFY_TOKEN_2",
        "DASHSCOPE_API_KEY",
        "DASHSCOPE_API_BASE",
        "TRIPO_API_KEY",
        "MESHY_API_KEY",
      ]),
      sub("Audio", ["ELEVEN_LABS_KEY"]),
    ]),
  }),
  // An agent's own settings get the agent's section; the provider keys it uses stay under "ai",
  // since other tools read them too.
  Object.freeze({
    id: "jen",
    label: "Jen (art director)",
    sub: Object.freeze([
      sub("", [
        "JEN_DEFAULT_ART_TOOL",
        "JEN_GEMINI_MODEL",
        "JEN_COMFYUI_URL",
        "JEN_FLATKEY_COLOR",
        "JEN_GALLERY_ROOTS",
        "JEN_FIGMA_ENABLED",
        "JEN_TELEGRAM_ENABLED",
        "JEN_MONTHLY_BUDGET_USD",
        "JEN_APPROVAL_ABOVE_USD",
        "SPRITE_STUDIO_MAX_USD_PER_RUN",
        "SPRITE_STUDIO_MAX_USD_PER_DAY",
        "JEN_MODEL_MONTHLY_BUDGET_USD",
      ]),
    ]),
  }),
  Object.freeze({
    id: "civcharts",
    label: "CivCharts",
    sub: Object.freeze([sub("", ["CIVCHARTS_API_KEY"])]),
  }),
  Object.freeze({
    id: "services",
    label: "Studio accounts",
    sub: Object.freeze([
      sub("", [
        "PLAY_DEVELOPER_ID",
        "PLAY_STATS_BUCKET",
        "ADMOB_PUBLISHER_ID",
        "ADMOB_OAUTH_CLIENT_ID",
        "ADMOB_OAUTH_CLIENT_SECRET",
        "ADMOB_REFRESH_TOKEN",
        "GA4_SERVICE_ACCOUNT_JSON",
      ]),
    ]),
  }),
  Object.freeze({
    id: "tools",
    label: "Other tools",
    sub: Object.freeze([
      sub("Figma", ["FIGMA_PAT"]),
      sub("Sketchfab", ["SKETCHFAB_API_KEY"]),
      sub("Telegram", ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"]),
      sub("Slack", ["SLACK_BOT_TOKEN", "SLACK_DELIVERY_CHANNEL"]),
      sub("Secrets scanning", ["GITLEAKS_BIN"]),
      sub("Companion", [
        "COMPANION_PORT",
        "COMPANION_LIFECYCLE_DAYS",
        "COMPANION_CLOUDFLARE_ENABLED",
        "COMPANION_CLOUDFLARE_SUBDOMAIN",
        "COMPANION_CLOUDFLARE_BASE_DOMAIN",
        "COMPANION_CLOUDFLARE_PUBLIC_URL",
        "COMPANION_CLOUDFLARE_ROUTER_PORT",
        "COMPANION_CLOUDFLARE_REGISTRY",
        "COMPANION_CLOUDFLARE_TUNNEL",
        "COMPANION_CLOUDFLARE_CLOUDFLARED",
        "COMPANION_CLOUDFLARE_R2_BUCKET",
      ]),
      sub("Google Sheets", ["ECONOMY_SHEETS_PARENT_ID"]),
    ]),
  }),
]);

/** Rows that are not in `.env.example`, each with the reason it is still a row. */
export const EXAMPLE_EXEMPT = Object.freeze({
  PLAYDREAMS_MCP_TOKEN_FILE:
    "the PD key file's path override (pd-key-file.mjs); shown only in the PlayDreams card's Advanced",
});

/** Computed: every name in `.env` or the publisher file that the registry does not know. */
export const CUSTOM_GROUP = Object.freeze({ id: "custom", label: "Custom Parameters" });
/** Registered, but shown only as the files strip's publisher status: never a row. */
export const STRIP_ONLY = Object.freeze(["PUBLISHER_ENV_FILE"]);
export const GROUP_IDS = Object.freeze([...KEY_GROUPS.map((g) => g.id), CUSTOM_GROUP.id]);
/** Every row key, in page order. */
export const PAGE_KEYS = Object.freeze(KEY_GROUPS.flatMap((g) => g.sub.flatMap((s) => s.keys)));

const PLACE = new Map(
  KEY_GROUPS.flatMap((g) =>
    g.sub.flatMap((s) => s.keys.map((k) => [k, { group: g.id, sub: s.label }])),
  ),
);
const ORDER = new Map(PAGE_KEYS.map((k, i) => [k, i]));

/** Where a key shows: { group, sub } (an alias under its canonical key), custom, or null. */
export function placeOf(key) {
  if (STRIP_ONLY.includes(key)) return null;
  return PLACE.get(canonicalName(key)) ?? { group: CUSTOM_GROUP.id, sub: "" };
}

/** The group id a key shows under; null for STRIP_ONLY, "custom" for a name the registry lacks. */
export const groupOf = (key) => placeOf(key)?.group ?? null;

/** Page order: registry keys by their `.env.example` position, then the rest by name. */
export function compareKeys(a, b) {
  const ia = ORDER.get(canonicalName(a)) ?? Number.MAX_SAFE_INTEGER;
  const ib = ORDER.get(canonicalName(b)) ?? Number.MAX_SAFE_INTEGER;
  return ia - ib || (a < b ? -1 : a > b ? 1 : 0);
}

/** The label of a group id. */
export const groupLabel = (id) =>
  id === CUSTOM_GROUP.id ? CUSTOM_GROUP.label : (KEY_GROUPS.find((g) => g.id === id)?.label ?? "");
