// The protected start of a Godot that draws pictures for the studio (design 2026-12-23, 4.1). Windows
// only. The program runs at low integrity, on a desktop of its own and in one job, so it cannot write
// to normal files, show a window or leave a process behind. There is no other way to start it here:
// when the protection fails, nothing runs.
//   protectedStart({ bin, args, folder, prepare, onLine }) -> { ready, send, close, closed, tail }
//     ready    { pid } or { error }          closed   { crashed, confirmed }, when it has ended. `confirmed`: Windows
//              said that none of its processes is left
//     close()  true when Windows confirmed within 5 s that no process of it is left
// `folder` is the only place that the program can write to (godot-private-folder.mjs), and `prepare()`
// makes it. The helper and its command are kept outside it, where the program cannot replace them.
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "./env-child.mjs";
import { systemTool } from "./windows-tools.mjs";

const SOURCE = fileURLToPath(new URL("./godot-protected-start.cs", import.meta.url));
const SCRIPT = fileURLToPath(new URL("./godot-protected-start.ps1", import.meta.url));
const CLOSE_MS = 7000; // the helper itself waits 5 s
const TAIL = 40;

/** The studio's own folder for this, outside every project. Windows names the user's folder: an
 *  environment variable could point into a project, and the helper is loaded from here. null: Windows
 *  does not say, as inside Codex's sandbox. */
export function previewHome(user = userInfo) {
  try {
    return join(user().homedir, "AppData", "Local", "PlayDreams", "godot-preview");
  } catch {
    return null;
  }
}

/** Calls `onLine` for each line. The rest of an endless one is dropped, not kept in memory. */
export function eachLine(stream, onLine, limit = 1024 * 1024) {
  let line = "";
  stream.setEncoding("utf8");
  stream.on("data", (text) => {
    const parts = text.split("\n");
    for (const [i, part] of parts.entries()) {
      if (line.length < limit) line += part.slice(0, limit - line.length);
      if (i === parts.length - 1) return;
      onLine(line.replace(/\r$/, ""));
      line = "";
    }
  });
}

/** The game's code reads its environment. env-child.mjs removes the harness's own secrets only. */
export const withoutSecrets = (env) =>
  Object.fromEntries(
    Object.entries(env).filter(([k]) => !/key|token|secret|passw|credential|auth/i.test(k)),
  );

/** One Windows argument. */
export function quoteArg(arg) {
  if (/["\r\n\0]/.test(arg)) throw Error("unusable argument");
  return `"${arg.replace(/\\+$/, "$&$&")}"`;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

export function protectedStart({
  bin,
  args,
  folder,
  onLine = () => {},
  home = previewHome(),
  platform = process.platform,
  spawnFn = spawn,
  prepare,
  tool = systemTool,
  closeMs = CLOSE_MS,
}) {
  const lines = [];
  let child;
  let pid;
  let ending = false;
  let answered;
  let ended;
  const ready = new Promise((r) => (answered = r));
  const closed = new Promise((r) => (ended = r));
  const fail = (error) => {
    answered({ error });
    ended({ crashed: false, confirmed: true });
  };

  async function start() {
    if (platform !== "win32") return fail("the protected start is for Windows only");
    let cmdFile;
    try {
      const { file, options } = tool("powershell"); // first: without it nothing is made
      await prepare();
      if (ending) return fail("closed");
      const digest = createHash("sha256").update(readFileSync(SOURCE)).digest("hex").slice(0, 16);
      cmdFile = join(home, `start-${process.pid}-${Date.now()}.txt`);
      writeFileSync(cmdFile, [bin, ...args].map(quoteArg).join(" "));
      const run = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT];
      child = spawnFn(
        file,
        [
          ...run,
          "-Dll",
          join(home, `helper-${digest}.dll`),
          "-Source",
          SOURCE,
          "-CmdFile",
          cmdFile,
        ].concat("-ParentPid", String(process.pid), "-UserFolder", folder),
        {
          ...options,
          env: { ...withoutSecrets(options.env), TEMP: home, TMP: home },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
    } catch (e) {
      if (cmdFile) rmSync(cmdFile, { force: true });
      return fail(e.message);
    }
    const done = () => rmSync(cmdFile, { force: true });
    const keep = (line) => {
      lines.push(line.slice(0, 500));
      if (lines.length > TAIL) lines.shift();
    };
    child.stdin.on("error", () => {}); // it closed first: `closed` says so
    child.on("error", (e) => {
      done();
      fail(e.message);
    });
    eachLine(child.stderr, keep);
    let first = true;
    eachLine(child.stdout, (line) => {
      // Only the first line is the helper's: it is written before the program runs.
      if (!first) {
        keep(line);
        return onLine(line);
      }
      first = false;
      done();
      let said;
      try {
        said = JSON.parse(/^\[HELPER\] (.*)$/.exec(line)[1]);
      } catch {
        said = { error: "the helper gave no answer" };
      }
      pid = said.pid;
      answered(said);
      if (ending) stop();
    });
    child.on("close", async (code) => {
      done();
      answered({ error: "the helper stopped early" });
      // 0, 8 and 10: the helper saw that nothing is left. Else its end closes the job; watch the pid.
      const confirmed = [0, 8, 10].includes(code);
      if (!confirmed) while (pid && alive(pid)) await new Promise((r) => setTimeout(r, 100));
      ended({ crashed: code !== 0, confirmed });
    });
  }

  /** The program is ended, not the helper: the helper then confirms that all of it is gone. */
  function stop() {
    try {
      if (pid) process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }

  start();
  return {
    ready,
    closed,
    tail: () => [...lines],
    send: (message) => child?.stdin.write(`${JSON.stringify(message)}\n`),
    async close() {
      ending = true;
      stop();
      let timer;
      const late = new Promise((r) => (timer = setTimeout(r, closeMs, false)));
      const gone = await Promise.race([closed.then(() => true), late]);
      clearTimeout(timer);
      if (!gone) child?.kill("SIGKILL"); // the job closes with the helper; `closed` still waits for the pid
      return gone;
    },
  };
}
