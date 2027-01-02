// The Keys page's "Get a key" links: for a secret key that is not set yet, the provider console page
// where the owner creates that key. ONE table (env-key-links.test.mjs: every link https, every key a
// registered secret, no path / number / switch key). Only consoles we are sure of; a provider left
// out shows no link. Constants of the code, never a user's value. Pure data.

export const KEY_LINKS = Object.freeze({
  OPENAI_API_KEY: "https://platform.openai.com/api-keys",
  GEMINI_API_KEY: "https://aistudio.google.com/apikey",
  GOOGLE_API_KEY: "https://aistudio.google.com/apikey",
  ELEVEN_LABS_KEY: "https://elevenlabs.io/app/settings/api-keys",
  TRIPO_API_KEY: "https://platform.tripo3d.ai/api-keys",
  MESHY_API_KEY: "https://www.meshy.ai/settings/api",
  FIGMA_PAT: "https://www.figma.com/settings",
  TELEGRAM_BOT_TOKEN: "https://t.me/BotFather",
  SLACK_BOT_TOKEN: "https://api.slack.com/apps",
  CIVCHARTS_API_KEY: "https://civcharts.com/developers",
  SKETCHFAB_API_KEY: "https://sketchfab.com/settings/password",
  ADMOB_OAUTH_CLIENT_SECRET: "https://console.cloud.google.com/apis/credentials",
});

/** The provider page where `key` is created, or null. */
export const keyLinkOf = (key) => KEY_LINKS[key] ?? null;
