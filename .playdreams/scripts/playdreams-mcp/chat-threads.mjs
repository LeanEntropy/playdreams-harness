// Image threads in the studio chat store ("Work on this"). A thread is a record { threadId,
// imageId, createdAt }, one per collection image id. Every transcript entry that belongs to a
// thread (owner message, reply, question, answer, result card) is ALSO appended to that thread's
// own log, so its history is read per thread with cursor pagination — never by filtering the
// global recent window, which rotates and holds only the last 100 entries. Files live beside the
// global transcript (studioPaths chatDir): threads.json and threads/<threadId>.jsonl. The host
// worker is the only writer, like the rest of the chat store.
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fail } from "./chat-input.mjs";
import { studioPaths } from "./studio-paths.mjs";

export const IMAGE_ID_RE = /^i-\d{3,6}$/;
export const THREAD_ID_RE = /^th_[a-f0-9]{12}$/;
export const PAGE_DEFAULT = 50;
export const PAGE_MAX = 200;

/** Thread files under the chat dir; null root → memory only (tests). */
export function createThreadFiles(root) {
  const dir = join(studioPaths(root).chatDir, "threads");
  const index = join(studioPaths(root).chatDir, "threads.json");
  const logOf = (id) => join(dir, `${id}.jsonl`);
  return {
    loadThreads() {
      try {
        const raw = JSON.parse(readFileSync(index, "utf8"));
        return Array.isArray(raw?.threads) ? raw.threads : [];
      } catch {
        return [];
      }
    },
    saveThreads(threads) {
      mkdirSync(dir, { recursive: true });
      const tmp = `${index}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ threads })}\n`);
      try {
        renameSync(tmp, index);
      } catch {
        rmSync(tmp, { force: true });
      }
    },
    append(id, entry) {
      mkdirSync(dir, { recursive: true });
      appendFileSync(logOf(id), `${JSON.stringify(entry)}\n`);
    },
    entries(id) {
      let text = "";
      try {
        text = readFileSync(logOf(id), "utf8");
      } catch {
        return [];
      }
      const out = [];
      for (const line of text.split("\n"))
        try {
          if (line.trim()) out.push(JSON.parse(line));
        } catch {}
      return out;
    },
  };
}

function memoryFiles() {
  let saved = [];
  const logs = new Map();
  return {
    loadThreads: () => saved,
    saveThreads: (t) => {
      saved = t.map((x) => ({ ...x }));
    },
    append: (id, e) => logs.set(id, [...(logs.get(id) ?? []), e]),
    entries: (id) => logs.get(id) ?? [],
  };
}

/** createThreads({ files, now }) — `files` from createThreadFiles, or null for memory only. */
export function createThreads({ files = null, now = Date.now } = {}) {
  const f = files ?? memoryFiles();
  const byId = new Map();
  const byImage = new Map();
  for (const t of f.loadThreads())
    if (THREAD_ID_RE.test(t?.threadId) && IMAGE_ID_RE.test(t?.imageId)) {
      byId.set(t.threadId, t);
      byImage.set(t.imageId, t);
    }
  return {
    /** The image's thread, made on first use: { thread, created }. */
    open(imageId) {
      if (typeof imageId !== "string" || !IMAGE_ID_RE.test(imageId))
        throw fail(400, "BAD_IMAGE", "a thread needs a collection image id (i-NNN)");
      const have = byImage.get(imageId);
      if (have) return { thread: { ...have }, created: false };
      const thread = {
        threadId: `th_${randomBytes(6).toString("hex")}`,
        imageId,
        createdAt: new Date(now()).toISOString(),
      };
      byId.set(thread.threadId, thread);
      byImage.set(imageId, thread);
      f.saveThreads([...byId.values()]);
      return { thread: { ...thread }, created: true };
    },
    get: (threadId) => (byId.has(threadId) ? { ...byId.get(threadId) } : null),
    /** A thread named by a client: it must exist. */
    require(threadId) {
      const t = typeof threadId === "string" ? byId.get(threadId) : undefined;
      if (!t) throw fail(404, "UNKNOWN_THREAD", "unknown thread");
      return { ...t };
    },
    append(threadId, entry) {
      if (byId.has(threadId)) f.append(threadId, entry);
    },
    /**
     * One page of a thread, oldest first. `before` is the cursor: entries with seq < before (seq
     * is the 1-based position in the thread log). nextCursor names the older page, or null.
     */
    page(threadId, { before, limit } = {}) {
      const thread = byId.get(threadId);
      if (!thread) throw fail(404, "UNKNOWN_THREAD", "unknown thread");
      const all = f.entries(threadId);
      const n = Math.min(Math.max(Number.parseInt(limit, 10) || PAGE_DEFAULT, 1), PAGE_MAX);
      const b = Number.parseInt(before, 10);
      const end = Number.isFinite(b) && b > 0 ? Math.min(b - 1, all.length) : all.length;
      const start = Math.max(0, end - n);
      return {
        thread: { ...thread },
        entries: all.slice(start, end).map((e, i) => ({ ...e, seq: start + i + 1 })),
        nextCursor: start > 0 ? start + 1 : null,
        total: all.length,
      };
    },
  };
}

/**
 * The thread identity of an incoming owner message, decided by the server. An answer (`ask`, the
 * question record it answers) inherits the question's thread and image and never the view's; a
 * message sent from a thread gets the image from the thread record. A client threadId or imageId
 * that disagrees is refused, and a bare imageId (no thread) is refused: the client never supplies
 * the image. → { threadId, imageId } or {} (the main chat).
 */
export function stampIdentity(threads, { ask, threadId, imageId }) {
  const conflict = (what) => fail(409, "THREAD_MISMATCH", `${what} does not match the thread`);
  if (ask) {
    const t = ask.threadId ? threads.get(ask.threadId) : null;
    if (threadId !== undefined && threadId !== (t?.threadId ?? null))
      throw conflict("the answer's threadId");
    if (imageId !== undefined && imageId !== (t?.imageId ?? null)) throw conflict("the imageId");
    return t ? { threadId: t.threadId, imageId: t.imageId } : {};
  }
  if (threadId === undefined) {
    if (imageId !== undefined)
      throw fail(400, "BAD_THREAD", "the image comes from the thread: send threadId, not imageId");
    return {};
  }
  const t = threads.require(threadId);
  if (imageId !== undefined && imageId !== t.imageId) throw conflict("the imageId");
  return { threadId: t.threadId, imageId: t.imageId };
}
