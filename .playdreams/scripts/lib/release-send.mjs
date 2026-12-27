// What is sent to a store is a private copy of the approved file, never the file in the project: a
// build or another program can replace that one between the approval and the upload. The copy is made
// before the approval is spent, so a full disk costs nothing, and it is kept only when its hash is the
// approved one. `root` is the release root (lib/release-upload.mjs releaseRootFor). The folder in its
// temp folder is named after the approval key, so `lane-outcome` finds it again.
import nodeFs from "node:fs";
import { basename, dirname, join } from "node:path";
import { sha256File } from "../release-verify-core.mjs";
import { execFileSyncCmd } from "./env-child.mjs";
import { pidAlive } from "./proc-identity.mjs";
import { projectTempFile } from "./project-tmp.mjs";
import { plainPath, STORE_INFO } from "./release-apple-tool.mjs";
import { systemTool } from "./windows-tools.mjs";

const NOTE = "owner.json";
const bare = (hash) => String(hash ?? "").replace(/^sha256:/i, "");

/** The same file: both hashes are known, and equal in either form. */
export const sameHash = (a, b) => bare(a) !== "" && bare(a) === bare(b);

export const copyFolder = (key, root) =>
  projectTempFile(`pd-release-${String(key).replace(/[^\w-]/g, "_")}`, { root });

/** Remove the copy of one approval. A copy that is still in use is left, and named. → null | text */
export function dropCopy(key, { root, fs = nodeFs }) {
  const dir = copyFolder(key, root);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return null;
  } catch (e) {
    return `${dir} could not be deleted (${e.code ?? e.message}). It holds a copy of the app; delete it yourself`;
  }
}

/** The command line of every process, or null when it can't be read. */
export function commandLines({
  exec = execFileSyncCmd,
  tool = systemTool,
  win = process.platform === "win32",
} = {}) {
  const cim = "Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }";
  try {
    const own = win ? tool("powershell") : { file: "ps", options: {} };
    const args = win
      ? ["-NoProfile", "-NonInteractive", "-Command", cim]
      : ["-axww", "-o", "command="];
    const opts = { ...own.options, encoding: "utf8", timeout: 30_000, maxBuffer: 1 << 26 };
    const lines = String(exec(own.file, args, opts))
      .split("\n")
      .filter(Boolean);
    return lines.length ? lines : null;
  } catch {
    return null;
  }
}

const DAY = 24 * 3600_000;
const IN_USE = "it is still in use";
const UNKNOWN = "the harness can't tell whether it is still in use";
/**
 * Delete the copies that a killed run left behind. A folder goes only when it holds this file's own
 * note for exactly that folder, its run has ended, and no process names it: fastlane outlives a killed
 * store-deploy. A run without a file names no folder, so that one, which is empty, waits a day.
 * → what was deleted and what was kept, as text.
 */
export function cleanCopies(root, o = {}) {
  const { fs = nodeFs, alive = pidAlive, commands = commandLines, now = Date.now() } = o;
  const done = [];
  let lines;
  for (const e of fs.readdirSync(projectTempFile("", { root }), { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.startsWith("pd-release-")) continue;
    const dir = projectTempFile(e.name, { root });
    let note;
    let keep = null;
    try {
      note = JSON.parse(fs.readFileSync(join(dir, NOTE), "utf8"));
      if (note.madeBy !== "store-deploy" || copyFolder(note.key, root) !== dir) continue;
      const fresh = !note.holds && now - fs.statSync(join(dir, NOTE)).mtimeMs < DAY;
      if (!Number.isInteger(note.pid) || fresh) keep = UNKNOWN;
      else if (alive(note.pid)) keep = IN_USE;
    } catch {
      continue;
    }
    if (!keep) {
      lines ??= { all: commands() };
      if (!lines.all) keep = UNKNOWN;
      else if (lines.all.some((l) => l.includes(e.name))) keep = IN_USE;
    }
    if (keep) done.push(`kept ${dir}: ${keep}`);
    else done.push(dropCopy(note.key, { root, fs }) ?? `deleted ${dir}`);
  }
  return done;
}

/**
 * The approved file, the AppStoreInfo.plist beside it when its hash `storeInfo` was approved, and
 * listing texts (`listing`: { from, dirs, sha256, hash(root) }), copied, and
 * `cwd`, a folder to run fastlane in that holds no settings. `pid`: the process that sends them.
 * `home` (an iPhone app only, not made yet) is for a private home folder.
 * → { ok: true, path, listingRoot, cwd, home } | { ok: false, status, reason, next }. On a refusal no copy is left.
 */
export function approvedCopy(o) {
  const { file, sha256, storeInfo, listing, key, root, pid, fs = nodeFs, hashFn = sha256File } = o;
  const dir = copyFolder(key, root);
  const no = (status, reason, next) => ({ ok: false, status, reason, next });
  try {
    fs.mkdirSync(dir, { mode: 0o700 }); // fails when it exists: another run may be sending from it
  } catch (e) {
    return e.code === "EEXIST"
      ? no(
          "copy_failed",
          `${dir} is already there: this approval is being used now, or an upload was cut off`,
          "if no upload is running, delete that folder and run the command again",
        )
      : no("copy_failed", `${dir} could not be made (${e.message})`, "fix it and run it again");
  }
  const path = file ? join(dir, basename(file)) : null;
  const listingRoot = listing ? join(dir, "listing") : null;
  const cwd = join(dir, "run");
  // The listing's hash leaves links out, so the copy does too.
  const filter = (p) => !fs.lstatSync(p).isSymbolicLink();
  try {
    const note = { madeBy: "store-deploy", key, pid, holds: Boolean(file || listing) };
    fs.writeFileSync(join(dir, NOTE), JSON.stringify(note));
    // deliver offers to set itself up, and stops, where it finds no folder of this name.
    fs.mkdirSync(join(cwd, "metadata"), { recursive: true });
    if (file) fs.copyFileSync(file, path);
    const info = storeInfo ? join(dir, STORE_INFO) : null;
    if (info) fs.copyFileSync(join(dirname(file), STORE_INFO), info);
    for (const d of listing?.dirs ?? [])
      if (fs.existsSync(join(listing.from, d)))
        fs.cpSync(join(listing.from, d), join(listingRoot, d), { recursive: true, filter });
    const same =
      (!file || sameHash(hashFn(path), sha256)) && (!info || sameHash(hashFn(info), storeInfo));
    if (same && (!listing || sameHash(listing.hash(listingRoot), listing.sha256)))
      return {
        ...{ ok: true, path, listingRoot, cwd },
        home: /\.ipa$/i.test(file ?? "") ? join(plainPath(dir) ?? dir, "home") : undefined,
      };
  } catch (e) {
    dropCopy(key, { root, fs });
    const what = file ?? "the listing";
    const full = e.code === "ENOSPC";
    return no(
      "copy_failed",
      full
        ? `the disk is full: there is no room for a copy of ${what} in ${dir}. Nothing was sent`
        : `${what} could not be copied (${e.message}). Nothing was sent`,
      `${full ? "free some space" : "fix it"} and run the command again; the approval still counts`,
    );
  }
  dropCopy(key, { root, fs });
  return no(
    "artifact_changed",
    `${file ?? "the listing"} is not what was approved: it changed meanwhile. Nothing was sent`,
    "check it again, then run the command again and approve what is there now",
  );
}
