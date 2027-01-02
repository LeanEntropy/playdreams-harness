// Opens a studio tab in the user's browser. The address carries a one-time sign-in code, and on Windows
// any program can read the command line of any other, also a game's own code in the protected Godot, and
// could sign in first. So there the code goes into a small page that such a program cannot read
// (lib/windows-private-file.mjs). The browser gets the page's path; the page posts the code to the
// studio (sprite-studio-shell.mjs), so it is in no address, title or history either.
// The browser is started directly: a .html file may open in an editor instead.
// Mac and Linux open the address itself: the protected Godot does not run there.
//   openStudioTab(url) -> Promise<remove>   throws with a message for the user; remove() deletes the page
import { randomBytes } from "node:crypto";
import { lstatSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn, spawnSync } from "../lib/env-child.mjs";
import { secretFolder } from "../lib/windows-private-file.mjs";
import { systemTool } from "../lib/windows-tools.mjs";
import { openBrowser } from "./browser-open.mjs";
import { BOOTSTRAP_TTL_MS } from "./studio-bootstrap.mjs";

const PAGE = /^open-[0-9a-f]{24}\.html$/;
const fail = (message) => Object.assign(new Error(message), { status: 500, code: "OPEN_FAILED" });

// The commands of the default browser and of Edge, which every Windows has. A browser from the
// Microsoft Store has no command of its own.
const ASK =
  "$ErrorActionPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; " +
  "$id = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice').ProgId; " +
  "foreach ($p in $id, 'MSEdgeHTM') { if ($p) { (Get-ItemProperty -LiteralPath \"Registry::HKEY_CLASSES_ROOT\\$p\\shell\\open\\command\").'(default)' } }";
function browserCommands() {
  const { file, options } = systemTool("powershell");
  const args = ["-NoProfile", "-NonInteractive", "-Command", ASK];
  const { stdout } = spawnSync(file, args, { ...options, encoding: "utf8", timeout: 20000 });
  return String(stdout ?? "").split(/\r?\n/);
}

/** `"C:\...\firefox.exe" -osint -url "%1"` with the page in it -> [program, args], or null. */
export function browserArgv(command, url, { stat = lstatSync } = {}) {
  const parts = [...String(command).matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
  const [program, ...args] = parts;
  if (!/^[a-z]:[\\/].*\.exe$/i.test(program ?? "") || !win32.isAbsolute(program)) return null;
  if (!stat(program, { throwIfNoEntry: false })?.isFile()) return null;
  if (!args.includes("%1")) args.push("%1");
  return [program, args.map((a) => (a === "%1" ? url : a))];
}

const text = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (action, code) => `<!doctype html><meta charset="utf-8"><title>Art Studio</title>
<form method="post" action="${text(action)}"><input type="hidden" name="code" value="${text(code)}">
<button>Open the Art Studio</button></form><script>document.forms[0].submit()</script>
`;

/** Pages of a studio that ended before it could delete them. Their codes ended with it. */
function sweep(folder) {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    try {
      if (PAGE.test(name) && Date.now() - statSync(path).mtimeMs > 2 * BOOTSTRAP_TTL_MS)
        rmSync(path);
    } catch {
      /* another studio was faster */
    }
  }
}

export function ownFolder(user = userInfo) {
  let home;
  try {
    home = user().homedir;
  } catch {
    // Seen inside Codex's Windows sandbox (ENOMEM).
    throw fail(
      "The studio was not opened: this program may not look up your Windows user. Inside a sandbox, such as the one of Codex, allow the command to run outside it, or use the studio_open tool.",
    );
  }
  return secretFolder(home);
}

export async function openStudioTab(
  href,
  {
    platform = process.platform,
    spawnImpl = spawn,
    folder = () => ownFolder(),
    commands = browserCommands,
    keepMs = BOOTSTRAP_TTL_MS,
  } = {},
) {
  const url = new URL(href);
  const code = url.searchParams.get("code");
  if (platform !== "win32" || code === null) {
    openBrowser(href, { platform, spawnImpl });
    return () => {};
  }
  url.searchParams.delete("code");
  const dir = folder();
  if (!dir)
    throw fail(
      "The studio was not opened: its sign-in could not be hidden from other programs on this computer. Windows PowerShell must be allowed to run for your user. Then try again.",
    );
  sweep(dir);
  const path = join(dir, `open-${randomBytes(12).toString("hex")}.html`);
  const local = pathToFileURL(path).href;
  const found = commands()
    .map((command) => browserArgv(command, local))
    .find(Boolean);
  if (!found)
    throw fail(
      "The studio was not opened: no browser was found. Set Chrome, Edge or Firefox as the default browser in Windows, then try again.",
    );
  writeFileSync(path, page(url.href, code), { flag: "wx", mode: 0o600 });
  const remove = () => rmSync(path, { force: true });
  setTimeout(remove, keepMs).unref();
  const child = spawnImpl(found[0], found[1], { stdio: "ignore", detached: true });
  child?.on?.("error", remove);
  child?.unref?.();
  return remove;
}
