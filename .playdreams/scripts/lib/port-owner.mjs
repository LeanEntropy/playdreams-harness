// Ends the program that listens on a port the harness gave out. Codex's Windows sandbox refuses the
// process list that `taskkill /T` needs, so there only the launcher ends and the web server below it stays.
import { spawnSync } from "./env-child.mjs";
import { systemTool } from "./windows-tools.mjs";

/** `netstat -ano -p TCP` -> the process that listens on 127.0.0.1:<port>, or null. */
export function listenerOf(text, port) {
  for (const line of String(text).split(/\r?\n/)) {
    const [proto, local, remote, , pid] = line.trim().split(/\s+/);
    // The state is a translated word; a listener has no other side.
    if (proto === "TCP" && local === `127.0.0.1:${port}` && remote === "0.0.0.0:0") return +pid;
  }
  return null;
}

/** Windows only. True when a program was ended. */
export function endListener(port, { platform = process.platform, kill = process.kill } = {}) {
  if (platform !== "win32" || !port) return false;
  const { file, options } = systemTool("netstat");
  const args = ["-ano", "-p", "TCP"];
  const r = spawnSync(file, args, { ...options, encoding: "utf8", timeout: 10_000 });
  const pid = listenerOf(r.stdout, port);
  if (!pid) return false;
  try {
    kill(pid);
    return true;
  } catch {
    return false;
  }
}
