// Device labels and the connect mode, split out of lib/pd-key-connect.mjs (which re-exports them).
import { hostname } from "node:os";

const OS_NAME = { win32: "Windows", darwin: "macOS", linux: "Linux" };
const CLIENT_NAME = {
  cli: "PlayDreams CLI",
  agent: "PlayDreams agent",
  studio: "PlayDreams Art Studio",
};

// pd-auth's validLabel (src/connect.mjs): at most 64 UTF-16 units of letters, digits, space and
// ._:()·@/- — so no "…". The host part is made ASCII: accents folded, anything else becomes "-".
const LABEL_MAX = 64;
const LABEL_BAD = /[^\p{L}\p{N} ._:()·@/-]+/gu;
const asciiPart = (v) =>
  String(v ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "device";
const clip = (s) => {
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > LABEL_MAX) break;
    out += ch;
  }
  return out.trim();
};

/** Any label made acceptable to pd-auth (bad characters → "-", cut at 64); undefined when empty. */
export function safeLabel(label) {
  if (typeof label !== "string") return undefined;
  return clip(label.replace(LABEL_BAD, "-")) || undefined;
}

/** "PlayDreams Art Studio on Windows · DESKTOP-7Q", cut (never with "…") to pd-auth's 64. */
export function deviceLabel(
  client = "cli",
  { platform = process.platform, host = hostname() } = {},
) {
  const os = OS_NAME[platform] ?? asciiPart(platform);
  return clip(`${CLIENT_NAME[client] ?? CLIENT_NAME.cli} on ${os} · ${asciiPart(host)}`);
}

/** Approve mode when asked (--no-browser), over SSH, or with no display; else loopback. */
export function pickMode({
  noBrowser = false,
  env = process.env,
  platform = process.platform,
} = {}) {
  if (noBrowser || env.SSH_CONNECTION || env.SSH_TTY) return "approve";
  if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) return "approve";
  return "loopback";
}
