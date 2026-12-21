// Which terminal window to open for a tab script, per OS (pure: every lookup is injected). Each
// candidate is { name, file, args, options }: `file` is an absolute executable, spawned with
// shell: false, detached, stdio ignored. The tab script itself (lib/terminal-script.mjs) runs the
// Jen wrapper; the terminal only hosts it.
//   win32  — Windows Terminal (wt.exe, a new window, titled, starting dir), else a detached
//            powershell.exe, which opens its own console window. wt.exe splits its command line on
//            ";", so a title or path holding one is refused rather than mis-split.
//   darwin — Terminal.app through osascript; the script path travels as an argv item and is
//            quoted inside AppleScript with `quoted form of`, never spliced into source.
//   linux  — the configured or first found of gnome-terminal, konsole, kitty, wezterm, xterm,
//            x-terminal-emulator; with no display, a detached tmux session (multi-arg form, tmux ≥ 3)
//            named per repository and generation (tmuxSessionName), so two repos never collide.
// spawnCandidate starts one candidate; the tmux client (`exits`) succeeds only when it exits 0.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { resolvePosixCommand, resolveWinCommand } from "./win-cmd.mjs";

export const LINUX_TERMINALS = Object.freeze([
  "gnome-terminal",
  "konsole",
  "kitty",
  "wezterm",
  "xterm",
  "x-terminal-emulator",
]);

const linuxArgs = (name, title, sh) => {
  const run = ["/bin/sh", sh];
  if (name === "gnome-terminal") return ["--title", title, "--", ...run];
  if (name === "konsole") return ["-e", ...run];
  if (name === "kitty") return ["--title", title, ...run];
  if (name === "wezterm") return ["start", "--", ...run];
  if (name === "xterm") return ["-T", title, "-e", ...run];
  return ["-e", ...run];
};

const APPLESCRIPT = [
  "on run argv",
  'tell application "Terminal" to do script ("/bin/sh " & quoted form of (item 1 of argv))',
  'tell application "Terminal" to activate',
  "end run",
];

/**
 * → { candidates: [...], error? }. `script` is the tab script's absolute path; `terminal` is
 * studio.jen.terminal ("auto" or one name). `resolve(cmd)` finds an absolute executable or null.
 */
export function terminalPlan({
  platform = process.platform,
  script,
  title = "Jen - Art Studio",
  cwd,
  terminal = "auto",
  env = process.env,
  resolve,
  session = "playdreams-jen",
}) {
  const find = resolve ?? defaultResolver(platform, env, cwd);
  if (platform === "win32") {
    if ([title, script, cwd].some((s) => String(s).includes(";")))
      return {
        candidates: [],
        error: 'a ";" in the title or a path: Windows Terminal would split it',
      };
    const ps = winPowershell(env);
    const psArgs = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script];
    const out = [];
    const wt = terminal === "auto" || terminal === "wt" ? find("wt.exe") : null;
    if (wt)
      out.push({
        name: "wt",
        file: wt,
        args: ["-w", "new", "--title", title, "-d", cwd, ps, ...psArgs],
        options: {},
      });
    if (terminal === "auto" || terminal === "powershell")
      // Detached: Node gives the child its own console window (the visible tab Jen runs in).
      out.push({ name: "powershell", file: ps, args: psArgs, options: {} });
    return out.length
      ? { candidates: out }
      : { candidates: [], error: `no terminal "${terminal}"` };
  }
  if (platform === "darwin") {
    const osa = find("osascript") ?? "/usr/bin/osascript";
    const args = [...APPLESCRIPT.flatMap((l) => ["-e", l]), script];
    return { candidates: [{ name: "terminal-app", file: osa, args, options: {} }] };
  }
  const names = terminal === "auto" ? LINUX_TERMINALS : [terminal];
  const out = [];
  const graphical = Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
  if (graphical || terminal !== "auto")
    for (const name of names.filter((n) => n !== "tmux")) {
      const file = find(name);
      if (file) out.push({ name, file, args: linuxArgs(name, title, script), options: {} });
    }
  if (terminal === "tmux" || (terminal === "auto" && !graphical)) {
    const tmux = find("tmux");
    if (tmux)
      out.push({
        name: "tmux",
        file: tmux,
        args: ["new-session", "-d", "-s", session, "/bin/sh", script],
        options: {},
        exits: true,
      });
  }
  if (out.length) return { candidates: out };
  return {
    candidates: [],
    error: graphical
      ? `no terminal found (tried ${names.join(", ")}): set studio.jen.terminal`
      : "no display and no tmux: run the printed command in a terminal yourself",
  };
}

function winPowershell(env) {
  const sys = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
  return join(sys, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function defaultResolver(platform, env, cwd) {
  if (platform === "win32") return (c) => resolveWinCommand(c, { env, cwd, skipCwd: true });
  return (c) => resolvePosixCommand(c, { env, cwd, skipCwd: true });
}

/** A tmux session name unique to the repository (studio home) and the open's generation. */
export function tmuxSessionName(home, generation) {
  const h = createHash("sha256").update(String(home)).digest("hex").slice(0, 12);
  return `playdreams-jen-${h}-g${Number(generation) || 0}`;
}

/**
 * Spawn one candidate detached. → { ok } | { ok: false, error }. A window candidate succeeds on its
 * spawn event; one marked `exits` (the tmux client, which returns once the session is made)
 * succeeds only when it exits 0 within `exitWaitMs`.
 */
export function spawnCandidate(spawnImpl, c, cwd, { exitWaitMs = 5_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(c.file, c.args, {
        ...c.options,
        cwd,
        detached: true,
        stdio: "ignore",
        shell: false,
      });
    } catch (e) {
      resolve({ ok: false, error: e?.message ?? String(e) });
      return;
    }
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.unref?.();
      resolve(r);
    };
    let timer = null;
    child.once("error", (e) => finish({ ok: false, error: e?.message ?? String(e) }));
    if (!c.exits) {
      child.once("spawn", () => finish({ ok: true }));
      return;
    }
    child.once("exit", (code, signal) =>
      finish(
        code === 0
          ? { ok: true }
          : { ok: false, error: `${c.name} exited ${code ?? signal} (session name taken?)` },
      ),
    );
    timer = setTimeout(() => finish({ ok: false, error: `${c.name} did not finish` }), exitWaitMs);
  });
}
