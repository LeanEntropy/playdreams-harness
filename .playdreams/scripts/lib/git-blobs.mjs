// The Git reads of gen-stock-hashes.mjs: a command's output, and the raw bytes of many blobs at once.
import { HARNESS_ROOT as REPO_ROOT } from "../paths.mjs";
import { execFileSync } from "./env-child.mjs";

export function defaultGit(args, { buffer = false } = {}) {
  return execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: buffer ? "buffer" : "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
}

// One `git cat-file --batch` for every unique blob, fed on stdin, returned as raw bytes: the path
// decides how they are hashed (hashManaged). Output is a stream of
// "<sha> blob <size>\n<size bytes>\n" records — parsed on a Buffer because the size header is in
// BYTES and a utf8 decode would desynchronise the reader on any multi-byte character.
export function defaultCatFile(shas) {
  if (!shas.length) return new Map();
  const out = execFileSync("git", ["cat-file", "--batch"], {
    cwd: REPO_ROOT,
    input: shas.join("\n") + "\n",
    maxBuffer: 512 * 1024 * 1024,
  });
  const contents = new Map();
  let i = 0;
  while (i < out.length) {
    const nl = out.indexOf(0x0a, i);
    if (nl < 0) break;
    const [sha, type, size] = out.toString("utf8", i, nl).split(" ");
    if (type !== "blob") break; // "<sha> missing" — the batch is unparseable past this point
    const start = nl + 1;
    const end = start + Number(size);
    contents.set(sha, out.subarray(start, end));
    i = end + 1; // records are newline-terminated
  }
  return contents;
}
