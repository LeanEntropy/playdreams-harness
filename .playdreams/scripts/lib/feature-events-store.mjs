// feature-events-store — the ONE authoritative event store for feature feedback, approvals and
// release acceptances: an append-only JSONL at `<main checkout>/.playdreams/var/state/
// feature-events.jsonl`. Every worktree writes to and reads from the MAIN checkout's copy (resolved
// from .git metadata with fs, no spawn — the same answer as `git rev-parse --git-common-dir`, see
// env-worktree.mjs), so nothing recorded in a worktree dies with it.
//
// Each row is `{seq, at, kind, feature, …fields, prevSha256}`. `seq` is 1-based and gap-free;
// `prevSha256` is the sha256 of the previous raw line (GENESIS for the first). The chain makes a
// casual hand edit visible to `verify-chain`; it is NOT a security boundary (anyone who can write
// the file can rewrite the chain). Appends take the owner-token lock (sprite-studio-lock.mjs), so
// two processes never lose a row or reuse a seq.
//
// The file is gitignored like every sibling under var/state/ (machine-local state): it is the
// authoritative record on this machine, not a committed artifact.
import { createHash } from "node:crypto";
import nodeFs, {
  appendFileSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { acquireLock, releaseLock } from "../sprite-studio-lock.mjs";
import { mainCheckoutRootFs } from "./env-worktree.mjs";

export const EVENTS_REL = `${STATE_DIR}/feature-events.jsonl`;
export const EVENTS_LOCK = `${STATE_DIR}/feature-events.wlock`;
export const PAGES_REL = `${STATE_DIR}/feature-pages.json`;
export const KINDS = [
  "feedback",
  "rule-added",
  "reference-proposed",
  "reference-approved",
  "asset-approved",
  "accepted-for-release",
  "acceptance-withdrawn",
  "feedback-dismissed",
];
export const GENESIS = "0".repeat(64);
export const sha256 = (s) => createHash("sha256").update(String(s)).digest("hex");

export class EventError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "EventError";
    this.code = code;
  }
}

/** The main checkout that owns the store; the given dir when it is not inside a git checkout. */
export function eventsRoot(cwd = process.cwd()) {
  return mainCheckoutRootFs(cwd, nodeFs, () => {}) ?? cwd;
}

function readRaw(root) {
  try {
    return readFileSync(join(root, EVENTS_REL), "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return "";
    throw e;
  }
}

const linesOf = (raw) => raw.split("\n").filter((l) => l !== "");

/** Every parseable row, in file order. A torn or hand-mangled line is skipped (verify-chain names it). */
export function readEvents(root) {
  const out = [];
  for (const l of linesOf(readRaw(root))) {
    try {
      const r = JSON.parse(l);
      if (r && typeof r === "object" && Number.isInteger(r.seq)) out.push(r);
    } catch {
      /* reported by verifyChain */
    }
  }
  return out;
}

/** { ok, count, break?: {line, seq, reason} } — the first place the chain does not hold. */
export function verifyChain(root) {
  const lines = linesOf(readRaw(root));
  let prev = GENESIS;
  for (let i = 0; i < lines.length; i++) {
    let r;
    try {
      r = JSON.parse(lines[i]);
    } catch {
      return { ok: false, count: lines.length, break: { line: i + 1, reason: "not valid JSON" } };
    }
    const at = { line: i + 1, seq: r?.seq ?? null };
    if (r?.seq !== i + 1)
      return {
        ok: false,
        count: lines.length,
        break: { ...at, reason: `seq ${r?.seq} != ${i + 1}` },
      };
    if (r.prevSha256 !== prev)
      return {
        ok: false,
        count: lines.length,
        break: { ...at, reason: "prevSha256 does not match the previous line" },
      };
    prev = sha256(lines[i]);
  }
  return { ok: true, count: lines.length };
}

function withStoreLock(root, fn, lockOpts = {}) {
  const held = acquireLock(join(root, EVENTS_LOCK), { waitMs: 5000, log: () => {}, ...lockOpts });
  try {
    return fn();
  } finally {
    releaseLock(held, { log: () => {} });
  }
}

/**
 * Append rows under the lock. `rows` is a list of `{kind, feature, …}` or a function
 * `(existingRows, at) => rows` (dedupe against the store inside the lock). `at` is ALWAYS the clock
 * now — a caller cannot pass it. Returns the rows written (with seq/at/prevSha256).
 */
export function appendEvents(
  root,
  rows,
  { now = () => new Date().toISOString(), lockOpts = {} } = {},
) {
  return withStoreLock(
    root,
    () => {
      const lines = linesOf(readRaw(root));
      const at = now();
      const todo = typeof rows === "function" ? rows(readEvents(root), at) : rows;
      if (!todo?.length) return [];
      let prev = lines.length ? sha256(lines.at(-1)) : GENESIS;
      let seq = lines.length;
      if (seq) {
        try {
          seq = JSON.parse(lines.at(-1)).seq;
        } catch {
          throw new EventError(
            "CHAIN",
            `${EVENTS_REL}: the last line is not valid JSON — run verify-chain`,
          );
        }
      }
      const written = [];
      let text = "";
      for (const r of todo) {
        const { kind, feature = null, seq: _s, at: _a, prevSha256: _p, ...rest } = r;
        if (!KINDS.includes(kind)) throw new EventError("BAD_KIND", `unknown event kind ${kind}`);
        const row = { seq: ++seq, at, kind, feature, ...rest, prevSha256: prev };
        const line = JSON.stringify(row);
        prev = sha256(line);
        text += `${line}\n`;
        written.push(row);
      }
      const p = join(root, EVENTS_REL);
      mkdirSync(dirname(p), { recursive: true });
      appendFileSync(p, text);
      try {
        const fd = openSync(p, "r+");
        fsyncSync(fd);
        closeSync(fd);
      } catch {
        /* durability best effort */
      }
      return written;
    },
    lockOpts,
  );
}

/**
 * True only for feedback the hooks captured from a comment whose tool-emitted access is `owner`.
 * CLI-appended feedback (`via: "cli"`) is unverified whatever author it declares.
 */
export const isOwnerFeedback = (e) =>
  e?.kind === "feedback" &&
  !e.elided &&
  e.access === "owner" &&
  e.via !== "cli" &&
  e.verified !== false &&
  typeof e.text === "string";

/** A source reference -> the event it names: `<seq>` / `seq:<n>`, a commentId, a fingerprint or a source string. */
export function resolveEvent(events, ref) {
  const s = String(ref ?? "").trim();
  if (!s) return null;
  const m = /^(?:seq:)?(\d+)$/.exec(s);
  if (m) return events.find((e) => e.seq === Number(m[1])) ?? null;
  return (
    events.find(
      (e) => e.kind === "feedback" && (e.commentId === s || e.fingerprint === s || e.source === s),
    ) ?? null
  );
}

/** `claude.ai/(code/)artifact/<id>` -> `artifact:<id>`; any other URL -> origin+path, no query/hash. */
export function pageKey(url) {
  const s = String(url ?? "").trim();
  const m = /claude\.ai\/(?:code\/)?artifact\/([A-Za-z0-9_-]+)/.exec(s);
  if (m) return `artifact:${m[1]}`;
  return s.replace(/[?#].*$/, "").replace(/\/+$/, "");
}

export function readPages(root) {
  try {
    const j = JSON.parse(readFileSync(join(root, PAGES_REL), "utf8"));
    return j && typeof j === "object" && j.pages && typeof j.pages === "object" ? j.pages : {};
  } catch {
    return {};
  }
}

/** The feature a page is registered to, or null. */
export const featureOfPage = (root, url, pages = readPages(root)) =>
  pages[pageKey(url)]?.feature ?? null;

/** Register `url` to `feature` (the capture reminder watches feedback from registered pages). */
export function registerPage(
  root,
  { feature, url },
  { now = () => new Date().toISOString(), lockOpts } = {},
) {
  const key = pageKey(url);
  if (!key) throw new EventError("BAD_URL", "register-page needs --url <artifact url>");
  return withStoreLock(
    root,
    () => {
      const pages = readPages(root);
      pages[key] = { feature, url: String(url), at: now() };
      const p = join(root, PAGES_REL);
      mkdirSync(dirname(p), { recursive: true });
      const tmp = `${p}.tmp-${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify({ pages }, null, 2)}\n`);
      renameSync(tmp, p);
      return { key, ...pages[key] };
    },
    lockOpts,
  );
}
