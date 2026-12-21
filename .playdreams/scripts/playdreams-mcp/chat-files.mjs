// Studio chat persistence, written by the host worker only (the chat store's single writer):
// transcript.jsonl (what the artist and the sessions said), messages.jsonl (every message state
// transition with its target link) and inbox-index.json (the small summary the UserPromptSubmit hook
// reads, replaced atomically by a temp file in the same directory and a rename). The transcript and
// the message log rotate together at 5 MB. Every path is inside the project (studioPaths).
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { answerFields } from "./chat-answer.mjs";
import { originOfRecord, SNAPSHOT_V } from "./chat-provenance.mjs";
import { studioPaths } from "./studio-paths.mjs";

export const ROTATE_BYTES = 5 * 1024 * 1024;
const TAIL_BYTES = 512 * 1024;

const size = (p) => {
  try {
    return statSync(p).size;
  } catch {
    return 0;
  }
};

const UNREAD_STATES = new Set(["queued", "pushed", "claimable"]);

/** One messages.jsonl record: the whole message, so a new host can rebuild it. */
export const snapshotOf = (m, event, at) => ({
  v: SNAPSHOT_V,
  at,
  event,
  chatId: m.chatId,
  tabId: m.tabId,
  text: m.text,
  sender: m.sender,
  sentAt: m.at,
  state: m.state,
  targetLinkId: m.targetLinkId,
  targetPid: m.targetPid ?? null,
  former: [...(m.former ?? [])],
  origin: m.origin,
  ...(m.origin === "agent" ? { from: m.from, to: m.to, replyTo: m.replyTo } : {}),
  ...(m.pushAttempted ? { pushAttempted: true } : {}),
  ...answerFields(m),
  // A thread message keeps its server-stamped thread and image across a takeover.
  ...(m.threadId ? { threadId: m.threadId, imageId: m.imageId } : {}),
});

/**
 * Rebuild messages from the log after a takeover (last snapshot per chatId wins). An unread one
 * (queued, pushed, claimable) restarts as `queued` with no target and `held` for its old target:
 * it goes back to that link when it re-registers, and to any link only once that link's pid is
 * dead or `holdMs` passed, so it is never handed to two links. Claimed and confirmed keep their
 * owner, which can still reply.
 */
export function restoreMessages(records, { now, holdMs }) {
  const last = new Map();
  for (const r of records)
    if (r && typeof r.chatId === "string" && typeof r.text === "string") last.set(r.chatId, r);
  // A v2 record without a valid origin is quarantined: it stays in the log and is never routed.
  return [...last.values()].flatMap((r) => {
    const origin = originOfRecord(r);
    if (!origin) return [];
    const m = {
      chatId: r.chatId,
      tabId: r.tabId,
      text: r.text,
      sender: r.sender ?? "artist",
      at: r.sentAt ?? r.at,
      state: r.state,
      targetLinkId: r.targetLinkId ?? null,
      targetPid: r.targetPid ?? null,
      former: new Set(Array.isArray(r.former) ? r.former : []),
      held: null,
      origin,
      ...(origin === "agent" ? { from: r.from ?? null, to: r.to ?? null, replyTo: r.replyTo } : {}),
      ...(r.pushAttempted ? { pushAttempted: true } : {}),
      ...(r.answeredBy
        ? { answeredBy: r.answeredBy, answeredAt: r.answeredAt, answerDigest: r.answerDigest }
        : {}),
      ...(typeof r.threadId === "string" ? { threadId: r.threadId, imageId: r.imageId } : {}),
    };
    if (UNREAD_STATES.has(m.state)) {
      if (m.targetLinkId)
        m.held = { linkId: m.targetLinkId, pid: m.targetPid, until: now + holdMs };
      m.state = "queued";
      m.targetLinkId = null;
    }
    return [m];
  });
}

/** createChatFiles(root, { rotateBytes }) → { appendTranscript, appendMessage, setLive, loadMessages, writeIndex, tail }. */
export function createChatFiles(root, { rotateBytes = ROTATE_BYTES } = {}) {
  const p = studioPaths(root);
  let dirReady = false;
  const ensureDir = () => {
    if (dirReady) return;
    mkdirSync(p.chatDir, { recursive: true });
    mkdirSync(dirname(p.inboxIndex), { recursive: true });
    dirReady = true;
  };
  const rotated = (f) => f.replace(/\.jsonl$/, ".1.jsonl");
  let live = () => [];
  function rotateIfNeeded() {
    if (size(p.transcript) < rotateBytes && size(p.messages) < rotateBytes) return;
    for (const f of [p.transcript, p.messages]) {
      try {
        rmSync(rotated(f), { force: true });
        renameSync(f, rotated(f));
      } catch {}
    }
    // Carry every open message into the fresh log, so a second rotation can never drop one.
    const carried = live().map((r) => `${JSON.stringify(r)}\n`);
    if (carried.length) appendFileSync(p.messages, carried.join(""));
  }
  const append = (file, rec) => {
    ensureDir();
    rotateIfNeeded();
    appendFileSync(file, `${JSON.stringify(rec)}\n`);
  };
  return {
    appendTranscript: (rec) => append(p.transcript, rec),
    appendMessage: (rec) => append(p.messages, rec),
    /** `fn()` → the snapshots of every open message, re-written after a rotation. */
    setLive(fn) {
      live = fn;
    },
    /** Every message snapshot in the log (rotated file first), oldest first. */
    loadMessages() {
      const out = [];
      for (const f of [rotated(p.messages), p.messages]) {
        let text = "";
        try {
          text = readFileSync(f, "utf8");
        } catch {
          continue;
        }
        for (const line of text.split("\n")) {
          try {
            if (line.trim()) out.push(JSON.parse(line));
          } catch {}
        }
      }
      return out;
    },
    /** Replace the inbox index atomically. A failed rename leaves the previous index intact. */
    writeIndex(index) {
      ensureDir();
      const tmp = `${p.inboxIndex}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(index)}\n`);
      for (let i = 0; i < 5; i++) {
        try {
          renameSync(tmp, p.inboxIndex);
          return true;
        } catch (e) {
          // Windows: a reader holding the file open makes the rename fail briefly.
          if (e?.code !== "EPERM" && e?.code !== "EBUSY" && e?.code !== "EACCES") break;
        }
      }
      rmSync(tmp, { force: true });
      return false;
    },
    /** The last `n` transcript entries (read from at most the file's last 512 KB). */
    tail(n = 100) {
      let text;
      try {
        const buf = readFileSync(p.transcript);
        text = buf.subarray(Math.max(0, buf.length - TAIL_BYTES)).toString("utf8");
      } catch {
        return [];
      }
      const out = [];
      for (const line of text.split("\n").slice(-n - 1)) {
        try {
          if (line.trim()) out.push(JSON.parse(line));
        } catch {}
      }
      return out.slice(-n);
    },
  };
}
