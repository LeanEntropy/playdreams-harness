// Can an overflow record be deleted without losing a byte? Only when git already holds it. This
// proves it per file with a FIXED number of git calls however many files there are (each spawn
// costs ~450 ms on Windows): rev-parse, ls-tree, ls-files --stage, ls-files -v, and — only for files
// whose raw bytes do not already hash to the HEAD blob — ONE `check-attr` and ONE `cat-file --batch`.
// Preserved means: tracked; the HEAD blob exists; nothing staged (index == HEAD, stage 0); a plain
// blob, not a submodule, skip-worktree or assume-unchanged entry; and the working bytes equal either
// the raw blob (`git show <sha>:<path>` returns exactly them) or the blob's CRLF rendering — every LF
// written as CRLF, the blob holding no CR — which is what an EOL-converting checkout writes (a CRLF
// working copy under core.autocrlf). The rendering is computed here from the raw blob: `cat-file
// --batch --filters` prints the UNFILTERED size in its header, so its output cannot be split. A path
// with a content filter (Git LFS included), `ident` or `working-tree-encoding` is kept: its checkout
// depends on drivers and stores outside the commit. Anything else, and any git failure, is NOT
// preserved: the file is kept. `error` says when git itself failed. Never throws.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { join } from "node:path";
import { MEMORY_OVERFLOW_DIR } from "../paths.mjs";
import { execFileSync } from "./env-child.mjs";
import { sha256 } from "./overflow-preserved.mjs";

export const SAFE_NAME = /^[A-Za-z0-9._-]+\.overflow\.md$/;
export const CONTENT_ATTRS = ["filter", "ident", "working-tree-encoding"];

export function defaultRunGit(root) {
  return (args, { cwd = root, input } = {}) =>
    execFileSync("git", args, {
      cwd,
      input,
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["pipe", "pipe", "ignore"],
    });
}

/** The id git gives these bytes as a blob — computed here, so a raw match costs no spawn. */
export function blobId(buf, algo) {
  return createHash(algo).update(`blob ${buf.length}\0`).update(buf).digest("hex");
}

const records = (buf) => Buffer.from(buf).toString("utf8").split("\0").filter(Boolean);

function byPath(buf, parse) {
  const out = new Map();
  for (const rec of records(buf)) {
    const tab = rec.indexOf("\t");
    out.set(rec.slice(tab + 1), parse(rec.slice(0, tab).split(" ")));
  }
  return out;
}

function tagsByPath(buf) {
  const out = new Map();
  for (const rec of records(buf)) out.set(rec.slice(2), rec[0]);
  return out;
}

/** `git check-attr -z` output (path, attr, value triples) → the paths with any attribute set. */
export function contentFiltered(buf) {
  const f = Buffer.from(buf).toString("utf8").split("\0");
  const out = new Set();
  for (let i = 0; i + 2 < f.length; i += 3)
    if (f[i + 2] !== "unspecified" && f[i + 2] !== "unset") out.add(f[i]);
  return out;
}

/** The blob as an EOL-converting checkout writes it; null when it already holds a CR. */
export function crlfRendering(blob) {
  if (blob.includes(0x0d)) return null;
  return Buffer.from(blob.toString("latin1").replace(/\n/g, "\r\n"), "latin1");
}

/** `git cat-file --batch` output → one Buffer per request, null for a missing object. */
export function parseBatch(buf) {
  const out = [];
  let i = 0;
  while (i < buf.length) {
    const nl = buf.indexOf(0x0a, i);
    if (nl < 0) break;
    const header = buf.subarray(i, nl).toString("utf8").split(" ");
    if (header[1] !== "blob") {
      out.push(null);
      i = nl + 1;
      continue;
    }
    const size = Number(header[2]);
    out.push(buf.subarray(nl + 1, nl + 1 + size));
    i = nl + 1 + size + 1;
  }
  return out;
}

export function overflowEvidence(root, names, { runGit, fsLike = nodeFs } = {}) {
  const git = runGit ?? defaultRunGit(root);
  const files = {};
  const keep = (n, reason) => {
    files[n] = { preserved: false, reason };
  };
  const safe = [];
  for (const n of names) {
    if (SAFE_NAME.test(n)) safe.push(n);
    else keep(n, "unusual file name");
  }
  const none = (reason) => {
    for (const n of safe) keep(n, reason);
    return { head: null, top: null, error: reason, files };
  };
  if (!safe.length) return { head: null, top: null, error: null, files };

  let top;
  let prefix;
  let head;
  try {
    const out = git(["rev-parse", "--show-toplevel", "--show-prefix", "HEAD"]);
    [top, prefix, head] = Buffer.from(out).toString("utf8").split(/\r?\n/);
  } catch {
    return none("git unavailable or no commit");
  }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head ?? "")) return none("no HEAD commit");
  const algo = head.length === 64 ? "sha256" : "sha1";
  const dirFull = `${prefix}${MEMORY_OVERFLOW_DIR}`;

  let tree;
  let stage;
  let tags;
  try {
    const o = { cwd: top };
    tree = byPath(git(["ls-tree", "-z", "--full-tree", "HEAD", "--", `${dirFull}/`], o), (f) => ({
      mode: f[0],
      type: f[1],
      oid: f[2],
    }));
    stage = byPath(git(["ls-files", "-z", "-s", "--", dirFull], o), (f) => ({
      mode: f[0],
      oid: f[1],
      stage: f[2],
    }));
    tags = tagsByPath(git(["ls-files", "-z", "-v", "--", dirFull], o));
  } catch {
    return none("git failed");
  }

  const needFilter = [];
  for (const n of safe) {
    const full = `${dirFull}/${n}`;
    const s = stage.get(full);
    const t = tree.get(full);
    if (!s) keep(n, "untracked or ignored");
    else if (tags.get(full) !== "H" || s.stage !== "0")
      keep(n, "skip-worktree, assume-unchanged or unmerged");
    else if (!t) keep(n, "not in HEAD");
    else if (t.type !== "blob" || s.mode === "160000") keep(n, "special entry");
    else if (s.oid !== t.oid || s.mode !== t.mode) keep(n, "staged change");
    else {
      let bytes;
      try {
        bytes = fsLike.readFileSync(join(root, MEMORY_OVERFLOW_DIR, n));
      } catch {
        keep(n, "unreadable");
        continue;
      }
      const rec = { preserved: true, fullPath: full, blob: t.oid, sha256: sha256(bytes) };
      if (blobId(bytes, algo) === t.oid) files[n] = { ...rec, reason: "raw" };
      else needFilter.push({ n, rec, bytes });
    }
  }
  if (!needFilter.length) return { head, top, error: null, files };
  let eolOnly;
  let outs;
  try {
    const paths = needFilter.map((f) => f.rec.fullPath);
    const attrs = git(["check-attr", "-z", "--stdin", ...CONTENT_ATTRS], {
      cwd: top,
      input: `${paths.join("\0")}\0`,
    });
    const filtered = contentFiltered(attrs);
    for (const f of needFilter)
      if (filtered.has(f.rec.fullPath)) keep(f.n, "content filter, ident or encoding attribute");
    eolOnly = needFilter.filter((f) => !filtered.has(f.rec.fullPath));
    const input = eolOnly.map((f) => `${f.rec.blob}\n`).join("");
    outs = eolOnly.length ? parseBatch(git(["cat-file", "--batch"], { cwd: top, input })) : [];
  } catch {
    for (const f of needFilter) keep(f.n, "git failed");
    return { head, top, error: "git failed", files };
  }
  for (const [i, f] of eolOnly.entries()) {
    const crlf = outs[i] ? crlfRendering(outs[i]) : null;
    if (!outs[i]) keep(f.n, "HEAD blob unreadable");
    else if (crlf && Buffer.compare(crlf, f.bytes) === 0) files[f.n] = { ...f.rec, reason: "crlf" };
    else keep(f.n, "modified since HEAD");
  }
  return { head, top, error: null, files };
}
