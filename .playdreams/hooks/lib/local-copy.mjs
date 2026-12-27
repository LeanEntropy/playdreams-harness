// Whole-folder copies that would take a .env along (owner's decision, 2026-12-23):
//   - a copy that only writes to this computer runs, with a warning that names the file;
//   - the same copy sent elsewhere (another host, a network share, a pipe into an uploader, or an
//     upload of the copy later in the same command) is an upload of the .env, and is refused;
//   - an archive on standard output that no local file receives is printed, and is refused;
//   - when the command does not say where a copy goes (`$DEST`), it is treated as before.
// Names only: no file is opened.
import { readdirSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { optValue, positional } from "../../scripts/lib/shell-cd.mjs";
import { head, leaf, segments } from "../../scripts/lib/shell-write-args.mjs";
import { archiveOf, fileOrNull, plainPipes, received, tarFolder } from "./archive-output.mjs";
import { compressOf, forcedAdd, sends, sftpPuts, shows, uploadOf } from "./folder-upload.mjs";
import { globToRegex } from "./key-path-glob.mjs";
import { landing, staysOutOfPush } from "./push-scope.mjs";

const MAX_ENTRIES = 20_000;
const SKIP = new Set([".git", "node_modules"]);
const REMOTE = /^(?:[\w.-]+@)?[\w.-]{2,}:|^\w+:\/\/|^(?:\\\\|\/\/)[^\\/]/;
const PIPE_SENDS =
  /^(?:curl|wget|scp|sftp|ftp|nc|ncat|ssh|aws|gsutil|gcloud|rclone|iwr|irm|invoke-webrequest|invoke-restmethod)$/;
const slash = (p) => p.replaceAll("\\", "/");

/** The .env files under `dir` that no `leftOut` pattern matches, as paths relative to it. */
function envFiles(dir, leftOut, isEnv) {
  const rules = leftOut.map((x) =>
    globToRegex(slash(x).replace(/^\.\//, "").replaceAll("*", "**")),
  );
  const out = (rel) => rules.some((re) => re.test(rel) || re.test(basename(rel)));
  const found = [];
  const queue = [dir];
  for (let n = 0; queue.length && n < MAX_ENTRIES; ) {
    const at = queue.shift();
    let entries = [];
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      continue; // not there, a single file, or not readable: the copy cannot take it either
    }
    for (const e of entries) {
      n++;
      const rel = slash(relative(dir, join(at, e.name)));
      if (out(rel)) continue;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) queue.push(join(at, e.name));
      } else if (isEnv(e.name)) found.push(rel);
    }
  }
  return found;
}

/** Values of `--exclude X`, `--exclude=X`, zip's `-x A B` and robocopy's `/XF A B`. */
function exclusions(ops) {
  const out = [];
  let list = false;
  const rest = [];
  for (let i = 0; i < ops.length; i++) {
    const v = ops[i];
    if (v === "--exclude") out.push(ops[++i] ?? "");
    else if (v.startsWith("--exclude=")) out.push(v.slice(10));
    else if (/^(?:-x|\/X[FD])$/i.test(v)) list = true;
    else if (/^[-/][A-Za-z]/.test(v) && !/^\/\w+\//.test(v)) {
      list = false;
      rest.push(v);
    } else if (list) out.push(v);
    else rest.push(v);
  }
  return { leftOut: out.filter(Boolean), rest };
}

/** A script scripts/push.mjs is a `git push` under another name. */
const asPush = (w) =>
  w.some((v) => /(^|[\\/])scripts[\\/]push\.mjs$/.test(v)) ? ["git", "push"] : w;

/** One copy command as { from: [paths], to, flat }, `to` null for standard output; or null. */
function copyOf(verb, ops) {
  const short = ops.filter((v) => /^-[A-Za-z]+$/.test(v)).join("");
  const pos = positional(ops);
  if (verb === "rsync" || verb === "cp" || verb === "scp") {
    if (!/[rRa]/.test(short) && !ops.some((v) => /^--(?:recursive|archive)$/.test(v))) return null;
    return pos.length > 1 ? { from: pos.slice(0, -1), to: pos.at(-1) } : null;
  }
  if (verb === "copy-item" || verb === "cpi") {
    if (!ops.some((v) => /^-rec/i.test(v))) return null;
    const from = optValue(ops, ["-path", "-literalpath"]) ?? pos[0];
    return from ? { from: [from], to: optValue(ops, ["-destination"]) ?? pos[1] ?? "" } : null;
  }
  if (verb === "robocopy" || verb === "xcopy") {
    const [from, to] = ops.filter((v) => !/^\/[A-Za-z]+(?::.*)?$/.test(v));
    return from && to ? { from: [from], to } : null;
  }
  return uploadOf(verb, ops) ?? compressOf(verb, ops) ?? archiveOf(verb, ops);
}

/**
 * folderCopy(cmd, { cwd, isEnv }) -> { sent: [names] } or { printed: [names] } to refuse,
 * { kept: [names] } to warn about, or null. `isEnv(name)`: a real .env file name.
 */
export function folderCopy(cmd, { cwd, isEnv }) {
  const { segs, subs, paren } = segments(plainPipes(cmd));
  let dir = cwd;
  const all = segs.map((seg) => ({ ...seg, w: asPush(head(seg.w)) }));
  const kept = new Set();
  if (all.some(({ w }) => leaf(w[0] ?? "") === "sftp")) {
    const put = sftpPuts(cmd).flatMap(({ path, whole }) => {
      if (isEnv(basename(slash(path)).replace(/\*$/, ""))) return [path];
      const src = path.replace(/[\\/]?\*$/, "") || ".";
      return whole ? envFiles(resolve(cwd, src), [], isEnv).map((x) => slash(join(src, x))) : [];
    });
    if (put.length) return { sent: put };
  }
  for (let i = 0; i < all.length; i++) {
    const verb = leaf(all[i].w[0] ?? "");
    const ops = all[i].w.slice(1);
    if (verb === "cd" && ops[0] && !/[$`*?~]/.test(ops[0])) dir = resolve(dir, ops[0]);
    const { leftOut, rest } = exclusions(ops);
    // `git add -f .` then `git push`: the ignored .env is published with the rest.
    const added = forcedAdd(verb, rest);
    const pushed = added && all.slice(i + 1).some((s) => sends(s.w, []) && leaf(s.w[0]) === "git");
    if (added && !pushed) continue;
    const copy = added ? { ...added, to: "upload://" } : copyOf(verb, rest);
    if (!copy) continue;
    const at = verb === "tar" ? resolve(dir, tarFolder(ops)) : dir;
    // The .env named outright: a local copy keeps its own rule, printing or sending it does not.
    const own = copy.from.filter((f) => isEnv(basename(slash(f)).replace(/\*$/, "")));
    const inside = (copy.flat ? [] : copy.from).flatMap((f) => {
      const src = f.replace(/[\\/]?\*$/, "") || ".";
      if (/[$`*?~]/.test(src)) return [];
      return envFiles(isAbsolute(src) ? src : resolve(at, src), leftOut, isEnv).map((x) =>
        slash(join(src, x)),
      );
    });
    const files = [...own, ...inside];
    if (!files.length) continue;
    const later = all.slice(i + 1);
    const piped = [];
    for (const s of later) {
      if (!s.pipeIn && s.w.length) break; // no words: the end of a group, `(tar c .) > x`
      piped.push(s);
    }
    const target = copy.to ?? all[i].redirs[0] ?? null;
    const name = target && basename(slash(target).replace(/\/+$/, ""));
    // The copy may be renamed on the way (`mv x y`); any upload after it counts, whatever it names.
    const names = name ? [name] : [];
    for (const { w } of later)
      if (/^(?:mv|cp|move-item|copy-item|ren|rename-item)$/.test(leaf(w[0] ?? "")))
        if (w.some((v) => names.includes(basename(slash(v)))))
          names.push(basename(slash(w.at(-1))));
    const remote = (w) => leaf(w[0] ?? "") === "rsync" && w.some((v) => REMOTE.test(v));
    // `git push` sends only what is in its own repository.
    const apart =
      target && !subs.length && !paren && staysOutOfPush({ cmd, segs, at: i, target, dir });
    const sentLater = later.some(
      ({ w }) => (sends(w, names) || remote(w)) && !(apart && leaf(w[0]) === "git"),
    );
    const sent =
      (target && REMOTE.test(target)) ||
      piped.some((s) => PIPE_SENDS.test(leaf(s.w[0] ?? ""))) ||
      sentLater;
    if (sent) return { sent: files };
    if (copy.to ? !fileOrNull(copy.to) : !received([all[i], ...piped])) return { printed: files };
    // A broken link, or on Linux a pipe behind /dev or /proc: nobody can say where it goes.
    if (target && !/[$`*?~]/.test(target) && !landing(target, dir)) return { printed: files };
    if (
      /^(?:tar|zip|7z[ar]?|compress-archive)$/.test(verb) &&
      later.some(({ w }) => shows(w, names))
    )
      return { printed: files };
    for (const f of inside) kept.add(f);
  }
  for (const s of subs) {
    const inner = folderCopy(s, { cwd: dir, isEnv });
    if (inner?.sent || inner?.printed) return inner;
    for (const f of inner?.kept ?? []) kept.add(f);
  }
  return kept.size ? { kept: [...kept] } : null;
}
