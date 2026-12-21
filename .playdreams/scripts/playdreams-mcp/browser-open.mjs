// The OS browser opener: the one spawn the playdreams server's own code makes (studio_open). An
// argv spawn with no shell: the URL protocol handler on Windows, open on macOS, xdg-open elsewhere.
// Never explorer.exe or `cmd /c start`: both split a URL at '&', so studio_open's ?route=…&code=…
// reached the browser without its code (BAD_TOKEN, no chat panel) and the rest opened an Explorer
// window. The env goes through env-child, which scrubs secrets.
import { spawn } from "../lib/env-child.mjs";

/** [command, args] for opening `url` on `platform`. */
export function openerArgv(url, platform = process.platform) {
  if (platform === "win32") return ["rundll32.exe", ["url.dll,FileProtocolHandler", url]];
  if (platform === "darwin") return ["open", [url]];
  return ["xdg-open", [url]];
}

// The protocol handler also launches files and programs, so only a web URL is ever handed to it.
const isWebUrl = (url) => {
  try {
    const u = new URL(String(url));
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
};

/** Open `url` in the default browser, detached; a missing opener is swallowed, never thrown. */
export function openBrowser(url, { spawnImpl = spawn, platform = process.platform } = {}) {
  if (!isWebUrl(url)) return;
  const [cmd, args] = openerArgv(url, platform);
  const child = spawnImpl(cmd, args, { stdio: "ignore", detached: true });
  child?.on?.("error", () => {});
  child?.unref?.();
}
