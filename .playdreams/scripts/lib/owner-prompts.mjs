// owner-prompts — binds a `provenance: direct` rule quote to what the OWNER actually typed, without
// keeping what they typed. The UserPromptSubmit hook (hooks/prompt-record.mjs) records, per owner
// prompt, the session id, the message id (when the payload carries one) and sha256 hashes of the
// whole prompt and of each line and sentence, each normalized — NEVER the text. Same pattern as the
// maintainer-only owner-prompt recorder (kb-owner-prompts), shipped for game projects.
//
// Stored at `<main checkout>/.playdreams/var/state/owner-prompts.jsonl` (gitignored, beside the
// event store). Kept: the last MAX_ENTRIES prompts, no age limit — a rule is often recorded days
// after the owner said it. Appends are one short line (no lock, no read); past COMPACT_BYTES the file
// is rewritten to the newest MAX_ENTRIES (a prompt racing that rewrite can lose its line).
//
// What this stops: an agent claiming `direct` for words the owner never typed. What it does not:
// an agent that appends a forged hash line (any local file is writable by it).
import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { STATE_DIR } from "../paths.mjs";

export const OWNER_PROMPTS_REL = `${STATE_DIR}/owner-prompts.jsonl`;
/** What was typed on Codex: good as the quote of a memory entry, never for an approval. */
export const MEMORY_PROMPTS_REL = `${STATE_DIR}/memory-prompts.jsonl`;
export const MAX_ENTRIES = 2000;
// Compaction is checked by size (one stat), so an ordinary prompt never reads the file.
export const COMPACT_BYTES = 2 * 1024 * 1024;

/** NFKC, case-folded, whitespace collapsed, surrounding quotes and end punctuation dropped. */
export const normalizeQuote = (s) =>
  String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'`‘’“”\s]+|["'`‘’“”\s.!?]+$/g, "");

const sha = (s) => createHash("sha256").update(s).digest("hex");

const COMMAND_RE = /^\s*(?:\[\$[^\]]*\]\([^)]*\)|\$[a-z][\w:-]*)\s+/i;
const sentencesOf = (t) => t.split(/\r?\n/).flatMap((l) => l.split(/(?<=[.!?])\s+/));

/**
 * Every normalized piece a quote may match: the whole text, each line, each sentence, and the same
 * without a skill name in front (`$civi make level one shorter`).
 */
export function textPieces(text) {
  const t = String(text ?? "");
  const pieces = [t, t.replace(COMMAND_RE, "")].flatMap((x) => [
    x,
    ...x.split(/\r?\n/),
    ...sentencesOf(x),
  ]);
  return [...new Set(pieces.map(normalizeQuote).filter(Boolean))];
}

// True for a prompt that holds the quote: all of it, or each of its sentences.
function holds(quote) {
  const whole = normalizeQuote(quote);
  if (!whole) return () => false;
  const h = sha(whole);
  const each = sentencesOf(String(quote)).map(normalizeQuote).filter(Boolean).map(sha);
  return (e) => e.hashes.includes(h) || each.every((s) => e.hashes.includes(s));
}

function readEntries(root, rel) {
  let text = "";
  try {
    text = readFileSync(join(root, rel), "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const e = JSON.parse(line);
      if (Array.isArray(e?.hashes)) out.push(e);
    } catch {
      /* a torn line is not an entry */
    }
  }
  return out;
}

/** Record one prompt as hashes. Never throws: a recorder failure must never block a prompt. */
export function recordPrompt(
  root,
  payload,
  { now = () => new Date(), rel = OWNER_PROMPTS_REL } = {},
) {
  try {
    const hashes = textPieces(payload?.prompt).map(sha);
    if (!hashes.length) return false;
    const msg = payload?.message_id ?? payload?.prompt_id ?? payload?.uuid ?? null;
    const entry = {
      at: now().toISOString(),
      session: typeof payload?.session_id === "string" ? payload.session_id : null,
      messageId: typeof msg === "string" ? msg : null,
      hashes,
    };
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, `${JSON.stringify(entry)}\n`);
    if (statSync(p).size > COMPACT_BYTES) {
      const all = readEntries(root, rel);
      const tmp = `${p}.tmp-${process.pid}`;
      writeFileSync(
        tmp,
        all
          .slice(-MAX_ENTRIES)
          .map((e) => `${JSON.stringify(e)}\n`)
          .join(""),
      );
      renameSync(tmp, p);
    }
    return true;
  } catch {
    return false;
  }
}

/** Every prompt that holds the quote, or each of its sentences, oldest first. */
export function matchPrompts(root, quote, rel = OWNER_PROMPTS_REL) {
  return readEntries(root, rel).filter(holds(quote));
}

/** The first prompt that holds the quote, or each of its sentences, or null. */
export function matchPrompt(root, quote, rel = OWNER_PROMPTS_REL) {
  return readEntries(root, rel).find(holds(quote)) ?? null;
}
