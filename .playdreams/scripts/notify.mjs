import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";

// Telegram is the ONLY push channel the harness has — there is no second surface to
// fall back to (the site itself is pull-only, and nothing else reaches the user off
// the terminal). So an unsent notify can't be quietly rerouted; it has to be LOUD.
// `channel:"none"` marks the "nothing was even attempted" case, which is the one that
// used to no-op silently and leave an approval round waiting unseen.
export const NO_CHANNEL_REASON = "telegram disabled or missing credentials";

// The unmissable stderr banner every --notify caller prints when nothing was sent.
// Pure (string -> string) so it is unit-testable and identical across callers.
export function formatNotifySkip({ reason = NO_CHANNEL_REASON, url = "", what = "review" } = {}) {
  const lines = [
    "!!! ─────────────────────────────────────────────────────────────────",
    `!!! COMPANION NOT NOTIFIED — a ${what} round is waiting and NOTHING was sent.`,
    `!!!   reason: ${reason}`,
    "!!!   Telegram is the only push channel; there is no fallback surface.",
    "!!!   Enable it in .env (JEN_TELEGRAM_ENABLED=true + JEN_TELEGRAM_TOKEN +",
    "!!!   JEN_TELEGRAM_CHAT_ID), or TELL THE USER DIRECTLY in your reply —",
    "!!!   the round is invisible until someone opens it:",
  ];
  if (url) lines.push(`!!!   ${url}`);
  lines.push("!!! ─────────────────────────────────────────────────────────────────");
  return lines.join("\n");
}

export async function notify({ text, photoPath } = {}, cfg = {}, deps = {}) {
  const _fetch = deps.fetch ?? fetch;
  if (cfg?.telegram?.enabled !== true || cfg?.secretsPresent?.telegram !== true) {
    return { sent: false, channel: "none", reason: NO_CHANNEL_REASON };
  }
  const token = cfg._resolved.telegramToken;
  const chatId = cfg._resolved.telegramChatId;
  const base = `https://api.telegram.org/bot${token}`;
  if (photoPath) {
    const { readFile } = await import("node:fs/promises");
    const { basename } = await import("node:path");
    const form = new FormData();
    form.append("chat_id", chatId);
    if (text) form.append("caption", text);
    form.append("photo", new Blob([await readFile(photoPath)]), basename(photoPath));
    const res = await _fetch(`${base}/sendPhoto`, { method: "POST", body: form });
    const j = await res.json();
    return {
      sent: !!j.ok,
      channel: "telegram",
      reason: j.ok ? undefined : `telegram send failed: ${j.description ?? "unknown error"}`,
      response: j,
    };
  }
  const res = await _fetch(`${base}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
  const j = await res.json();
  return {
    sent: !!j.ok,
    channel: "telegram",
    reason: j.ok ? undefined : `telegram send failed: ${j.description ?? "unknown error"}`,
    response: j,
  };
}

// CLI: node .playdreams/scripts/notify.mjs "<text>" [photoPath]
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const [, , text, photoPath] = process.argv;
  const { loadJenConfig } = await import("./jen-config.mjs");
  const cfg = loadJenConfig(".");
  notify({ text, photoPath }, cfg).then((r) => {
    console.log(JSON.stringify(r));
    if (!r.sent) console.error(formatNotifySkip({ reason: r.reason }));
  });
}
