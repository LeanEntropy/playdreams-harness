// studio_open with no studio host in this server (standalone): start the studio CLI
// (studio.mjs open), which serves the studio in-process with no session and no PD key, so opening
// the studio — the Keys page above all — is never a dead end. The child is detached and writes
// to a project-local log; the call waits (bounded) for its "open" line, else names the command.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { spawn } from "../lib/env-child.mjs";
import { landingOf, STUDIO_FALLBACK, STUDIO_OPENED_MESSAGE } from "./studio-tools.mjs";

const LOG = [".playdreams", "var", "tmp", "studio-cli.log"];
const OPEN_LINE = "The studio is open in your browser";

/** The fallback command line for these studio_open args. */
export function fallbackCommand({ route, section } = {}) {
  return [STUDIO_FALLBACK, ...cliArgs({ route, section })].join(" ");
}

// The CLI's --route / --section for studio_open args: a Keys section lands on route keys, and the
// section is passed on only when it names a group (section "keys" is the page itself).
function cliArgs({ route, section } = {}) {
  if (route === undefined && !section) return [];
  const { tab, hash } = landingOf(route, section);
  return ["--route", tab, ...(hash ? ["--section", hash] : [])];
}

/** The error text when even the fallback did not open: it names the command to run by hand. */
export function fallbackFailedText(args, why) {
  return `the studio is not running in this session${why ? ` (${why})` : ""}. Ask the user to run \`${fallbackCommand(args)}\` in a terminal in the project folder: it serves the studio with no session and no PD key.`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * openViaCli(root, { route, section }, { spawnImpl, fs, waitMs }) → the studio_open result, or
 * throws an Error whose message is fallbackFailedText.
 */
export async function openViaCli(root, args = {}, o = {}) {
  const { spawnImpl = spawn, fs = nodeFs, waitMs = 8000, stepMs = 200 } = o;
  const log = nodePath.join(root, ...LOG);
  fs.mkdirSync(nodePath.dirname(log), { recursive: true });
  fs.writeFileSync(log, "");
  const fd = fs.openSync(log, "a");
  const argv = [nodePath.join(root, ".playdreams", "scripts", "studio.mjs"), "open"];
  const tab =
    args.route === undefined && !args.section ? undefined : landingOf(args.route, args.section).tab;
  argv.push(...cliArgs(args));
  let exited = null;
  try {
    const child = spawnImpl(process.execPath, argv, {
      cwd: root,
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    child?.on?.("error", (e) => {
      exited = e?.code ?? "ERROR";
    });
    child?.on?.("exit", (code) => {
      exited = `exit ${code}`;
    });
    child?.unref?.();
  } finally {
    fs.closeSync(fd);
  }
  for (let t = 0; t <= waitMs; t += stepMs) {
    let text = "";
    try {
      text = fs.readFileSync(log, "utf8");
    } catch {}
    if (text.includes(OPEN_LINE)) {
      return {
        opened: true,
        tab: tab ?? "gallery",
        ...(args.section ? { section: args.section } : {}),
        via: "studio-cli",
        message: STUDIO_OPENED_MESSAGE,
      };
    }
    if (exited) break;
    await sleep(stepMs);
  }
  throw new Error(fallbackFailedText(args, exited ?? "it did not open in time"));
}
