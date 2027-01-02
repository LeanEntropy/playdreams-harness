// release/<id>/builds/: where every release build is made. One rule (plan section 4):
//   1. work in builds/.tmp-<pid>-<random>/, which starts empty;
//   2. verify the finished files there;
//   3. rename the folder to its final name, which has never existed before.
// So a folder with a final name is complete and matches its own manifest, "current" is the newest
// one, and an interrupted build leaves only a .tmp- folder. The next build removes that leftover:
// the process ID in the name keeps it from removing a build that is still running.
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { pidAlive } from "./proc-identity.mjs";

export const KEEP_BUILDS = 3;
const TMP_RE = /^\.tmp-(\d+)-[0-9a-f]+$/;
const DAY_MS = 86_400_000;

const buildsDir = (home) => join(home, "builds");

const unlink = (p) => {
  try {
    unlinkSync(p);
  } catch {
    rmdirSync(p); // a directory link on some Windows setups
  }
};

/** Remove a tree. Every link in it is unlinked first, so a linked folder is never emptied. */
export function removeTree(dir) {
  if (!existsSync(dir)) return;
  const dropLinks = (d) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) unlink(p);
      else if (st.isDirectory()) dropLinks(p);
    }
  };
  dropLinks(dir);
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

const tmpPath = (dir, pid = process.pid) =>
  join(dir, `.tmp-${pid}-${randomBytes(6).toString("hex")}`);

function sweep(dir, alive) {
  for (const name of readdirSync(dir)) {
    const m = TMP_RE.exec(name);
    if (!m) continue;
    try {
      // A day-old folder is stale even if its process ID is in use again.
      const old = Date.now() - statSync(join(dir, name)).mtimeMs > DAY_MS;
      if (old || !alive(Number(m[1]))) removeTree(join(dir, name));
    } catch {
      /* still held open: the build after this one tries again */
    }
  }
}

/** Clear what a dead build left, then make this build's own empty work folder. */
export function openBuild(home, { pid = process.pid, alive = pidAlive } = {}) {
  const dir = buildsDir(home);
  mkdirSync(dir, { recursive: true });
  // Self-ignoring: a project whose .gitignore predates releases still never commits a build.
  if (!existsSync(join(dir, ".gitignore"))) writeFileSync(join(dir, ".gitignore"), "*\n");
  sweep(dir, alive);
  const tmp = tmpPath(dir, pid);
  mkdirSync(tmp);
  return { tmp };
}

// Numbers in a name count as numbers: version code 100000000 is newer than 30000000.
const byNumber = new Intl.Collator("en", { numeric: true }).compare;

/** Finished builds of one kind ("web", "debug"), newest first, as absolute paths. */
export function listBuilds(home, kind) {
  const dir = buildsDir(home);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.startsWith(`${kind}-`))
    .sort((a, b) => byNumber(b, a))
    .map((n) => join(dir, n));
}

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:.]/g, "");
const parseStamp = (s) => {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/.exec(s);
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]) : 0;
};

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Rename a finished folder into place. Never replaces anything: a taken name is an error. */
export function moveFolder(from, to, rename = renameSync) {
  for (let busy = 0; ; busy++)
    try {
      return rename(from, to);
    } catch (e) {
      // A virus scanner can hold a fresh file open for a moment on Windows.
      if (existsSync(to) || !["EPERM", "EACCES", "EBUSY"].includes(e.code) || busy > 20) throw e;
      pause(100);
    }
}

/**
 * Publish a finished work folder as `builds/<kind>-<time>` and drop all but the newest three of that
 * kind. The name is always later than the newest build's, so a clock that moved back cannot hide a
 * new build.
 */
export function publishBuild(home, tmp, kind, { now = Date.now, rename } = {}) {
  for (;;) {
    const newest = listBuilds(home, kind)[0];
    const last = newest ? parseStamp(basename(newest).slice(kind.length + 1)) : 0;
    const target = join(buildsDir(home), `${kind}-${stamp(Math.max(now(), last + 1))}`);
    try {
      moveFolder(tmp, target, rename && ((from, to) => rename(from, to, renameSync)));
    } catch (e) {
      if (existsSync(target)) continue; // another build took the name: choose a later one
      throw e;
    }
    for (const old of listBuilds(home, kind).slice(KEEP_BUILDS)) dropOld(home, old);
    return target;
  }
}

/** Publish a finished release as `builds/android-<versionCode>`, and keep the newest three. */
export function publishRelease(home, tmp, code) {
  const target = join(buildsDir(home), `android-${code}`);
  moveFolder(tmp, target);
  for (const old of listBuilds(home, "android").slice(KEEP_BUILDS)) dropOld(home, old);
  return target;
}

export const publishWebBuild = (home, tmp, opts) => publishBuild(home, tmp, "web", opts);

// Renamed first, so a removal that is cut short never leaves half a build under a final name.
function dropOld(home, dir) {
  try {
    const gone = tmpPath(buildsDir(home));
    renameSync(dir, gone);
    removeTree(gone);
  } catch {
    /* in use (a server may be reading it): the next build tries again */
  }
}
