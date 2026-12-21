// The value the harness uses when a key is unset, for the Keys page's faded default. ONE table,
// checked against the code that applies each default (env-defaults.test.mjs: telemetry, Jen and the
// spend limits through their own resolvers, the rest by the literal at the read site in `from`). Only
// non-secret keys; a default is a constant of the code, never a user's value. Pure data, plus the
// formatter that writes a default by its kind ($5.00, on / off, plain text).

export const KEY_DEFAULTS = Object.freeze({
  HARNESS_TELEMETRY: Object.freeze({ value: "on", from: "lib/telemetry-switch.mjs" }),
  PLAYDREAMS_SHARE_LESSONS: Object.freeze({ value: "on", from: "lib/share-switches.mjs" }),
  PLAYDREAMS_REPORT_INSIGHTS: Object.freeze({ value: "on", from: "lib/share-switches.mjs" }),
  PLAYDREAMS_SCREENSHOT_RETENTION: Object.freeze({
    value: "200",
    from: "lib/screenshot-retention.mjs",
  }),
  MCPWRAP_FORCE_CLI: Object.freeze({ value: "0", from: "../engines/unity/mcp-wrap/client.mjs" }),
  MCPWRAP_NO_REFLECTION: Object.freeze({ value: "0", from: "../engines/unity/mcp-wrap/batch.mjs" }),
  MCPWRAP_NO_GATE: Object.freeze({ value: "0", from: "../engines/unity/mcp-wrap/gate.mjs" }),
  MCPWRAP_BENCH: Object.freeze({ value: "0", from: "../engines/unity/mcp-wrap/batch.mjs" }),
  MCPWRAP_MAX_OPS: Object.freeze({ value: "50", from: "../engines/unity/mcp-wrap/batch.mjs" }),
  DASHSCOPE_API_BASE: Object.freeze({
    value: "https://dashscope-intl.aliyuncs.com",
    from: "jen-config.mjs",
  }),
  JEN_DEFAULT_ART_TOOL: Object.freeze({ value: "runcomfy", from: "jen-config.mjs" }),
  JEN_GEMINI_MODEL: Object.freeze({ value: "gemini-3-pro-image", from: "jen-config.mjs" }),
  JEN_COMFYUI_URL: Object.freeze({ value: "http://127.0.0.1:8000", from: "jen-config.mjs" }),
  JEN_FLATKEY_COLOR: Object.freeze({ value: "#FF00FF", from: "jen-config.mjs" }),
  JEN_GALLERY_ROOTS: Object.freeze({
    value: "art,screenshots,.playdreams/var/screenshots/web",
    from: "companion-gallery.mjs",
  }),
  JEN_FIGMA_ENABLED: Object.freeze({ value: "false", from: "jen-config.mjs" }),
  JEN_TELEGRAM_ENABLED: Object.freeze({ value: "false", from: "jen-config.mjs" }),
  JEN_MONTHLY_BUDGET_USD: Object.freeze({ value: "10", from: "jen-config.mjs" }),
  JEN_APPROVAL_ABOVE_USD: Object.freeze({ value: "0.5", from: "jen-config.mjs" }),
  SPRITE_STUDIO_MAX_USD_PER_RUN: Object.freeze({ value: "5", from: "spend-limits.mjs" }),
  SPRITE_STUDIO_MAX_USD_PER_DAY: Object.freeze({ value: "25", from: "spend-limits.mjs" }),
  JEN_MODEL_MONTHLY_BUDGET_USD: Object.freeze({ value: "3", from: "model-budget.mjs" }),
  PLAYDREAMS_FIX_BUDGET: Object.freeze({ value: "3", from: "fix-budget.mjs" }),
  COMPANION_PORT: Object.freeze({ value: "4178", from: "companion-serve.mjs" }),
  COMPANION_LIFECYCLE_DAYS: Object.freeze({ value: "3", from: "companion-lifecycle.mjs" }),
  COMPANION_CLOUDFLARE_ENABLED: Object.freeze({ value: "false", from: "companion-registry.mjs" }),
  COMPANION_CLOUDFLARE_ROUTER_PORT: Object.freeze({ value: "4100", from: "companion-router.mjs" }),
  COMPANION_CLOUDFLARE_TUNNEL: Object.freeze({ value: "companion", from: "companion-dns.mjs" }),
  COMPANION_CLOUDFLARE_R2_BUCKET: Object.freeze({
    value: "companion-sites",
    from: "companion-publish.mjs",
  }),
});

/** The default of `key` as text, or null when it has none. */
export const defaultOf = (key) => KEY_DEFAULTS[key]?.value ?? null;

/**
 * A default written for the page by the key's kind (env-catalogue kindOf): a USD amount as $5.00, a
 * switch as on / off, anything else as it is. null in, null out.
 */
export function formatDefault(key, kind, value) {
  if (value == null) return null;
  if (kind === "number" && /USD/.test(key) && Number.isFinite(Number(value)))
    return `$${Number(value).toFixed(2)}`;
  if (kind === "bool") return /^(1|true|yes|on)$/i.test(value) ? "on" : "off";
  return String(value);
}
