// Capability reporting, check layers 2-4: the prose allowlist, the vocabulary cap and the copy
// guard. Pure (loadVocabulary reads one file through the injected fs). Every function returns
// reasons as "<kind>: <detail>"; an empty list means the text passed. Reasons are local text and
// may quote the offending token.
// Plan: the 2026-11-20 capability-reporting plan (maintainer repo) §5, §8.2-8.4, §11.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";

export const VOCABULARY_FILE = ".playdreams/capability-vocabulary.txt";
const MAX_UNKNOWN_RUN = 2;
const GUARD_LINE_CHARS = 20;
const GUARD_RUN_WORDS = 8;

const ALLOWED_CHAR = /[\p{L}0-9 .,:'\-()!?]/u;
const LEAD_STRIP = /^[('.,!?]+/u;
const TRAIL_STRIP = /[)'.,!?:]+$/u;
const NUMBER = /^[0-9]+(?:\p{L}{1,3})?$/u;
const WORD = [
  /^\p{Ll}+(?:'\p{Ll}+)*$/u, // lower-case word
  /^\p{Lu}\p{Ll}*(?:'\p{Ll}+)*$/u, // capitalized word
  /^\p{Lu}{2,5}s?$/u, // all-caps word of 2-5 letters (plural s kept)
  NUMBER, // a number, or a number with a unit of 1-3 letters
];

const hash8 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 8);
const charName = (c) =>
  `'${c === "\n" ? "\\n" : c === "\t" ? "\\t" : c}' (U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")})`;

/** The shipped vocabulary as a Set; throws when the file is unreadable or empty. */
export function loadVocabulary(root, { fsLike = nodeFs } = {}) {
  const text = fsLike.readFileSync(nodePath.join(root, VOCABULARY_FILE), "utf8");
  const words = String(text)
    .split(/\r?\n/)
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
  if (!words.length) throw new Error(`empty vocabulary: ${VOCABULARY_FILE}`);
  return new Set(words);
}

const isProseWord = (part) => WORD.some((re) => re.test(part));

function shapeRefusals(token) {
  const out = [];
  if (/\p{Ll}\p{Lu}/u.test(token)) out.push(`camel-case: ${token}`);
  if (/[\p{L}0-9]_[\p{L}0-9]/u.test(token)) out.push(`snake-case: ${token}`);
  if (/[^.\s]\.[^.\s]/u.test(token)) out.push(`dotted-name: ${token}`);
  if (/\p{L}[0-9]/u.test(token)) out.push(`letters-digits: ${token}`);
  if (/^-|-$/.test(token)) out.push(`edge-hyphen: ${token}`);
  if (/^:|:$/.test(token)) out.push(`edge-colon: ${token}`);
  if (/[^:]:[^:]/.test(token)) out.push(`inner-colon: ${token}`);
  return out;
}

/** Section 8.2 (prose allowlist) and 8.3 (vocabulary cap) refusals for one text field. */
export function proseRefusals(text, { vocabulary } = {}) {
  const s = String(text ?? "");
  const reasons = [];
  const bad = new Set();
  for (const c of s) if (!ALLOWED_CHAR.test(c)) bad.add(c);
  for (const c of bad) reasons.push(`character: ${charName(c)} is not allowed in prose`);
  if (/[\p{L}0-9]\(/u.test(s)) reasons.push("call-syntax: '(' directly after a letter or digit");
  if (/\(\s*\)/.test(s)) reasons.push("empty-parens: '()'");
  if (s.includes("--")) reasons.push("double-hyphen: '--'");

  const tokens = s
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.replace(LEAD_STRIP, "").replace(TRAIL_STRIP, ""))
    .filter(Boolean);
  for (const token of tokens) {
    const shaped = shapeRefusals(token);
    reasons.push(...shaped);
    const clean = [...token].every((c) => ALLOWED_CHAR.test(c));
    if (shaped.length || !clean || /[()]/.test(token)) continue;
    if (!token.split("-").every(isProseWord)) reasons.push(`not-prose: ${token}`);
  }

  if (!(vocabulary instanceof Set) || vocabulary.size === 0) {
    reasons.push("vocabulary: unavailable");
  } else {
    let run = [];
    const flush = () => {
      if (run.length > MAX_UNKNOWN_RUN) {
        reasons.push(`vocabulary: ${run.length} consecutive words outside it: ${run.join(" ")}`);
      }
      run = [];
    };
    for (const token of tokens) {
      for (const part of token.split(/[-']/).filter(Boolean)) {
        if (NUMBER.test(part) || vocabulary.has(part.toLowerCase())) flush();
        else run.push(part);
      }
    }
    flush();
  }
  return [...new Set(reasons)];
}

/** Section 8.4 normalization: lower-case, every non-letter-digit run to one space. */
const normalize = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** The copy guard of a set's member texts: hashes of long lines and of every 8-word run. */
export function copyGuardOf(memberTexts) {
  const lines = new Set();
  const runs = new Set();
  for (const text of memberTexts ?? []) {
    const raw = String(text ?? "").replace(/^﻿/, "");
    for (const line of raw.split(/\r?\n/)) {
      const n = normalize(line);
      if (n.length >= GUARD_LINE_CHARS) lines.add(hash8(n));
    }
    const words = normalize(raw).split(" ").filter(Boolean);
    for (let i = 0; i + GUARD_RUN_WORDS <= words.length; i++) {
      runs.add(hash8(words.slice(i, i + GUARD_RUN_WORDS).join(" ")));
    }
  }
  return { lines, runs };
}

const asSet = (v) => (v instanceof Set ? v : Array.isArray(v) ? new Set(v) : null);

/** Refusals when the text repeats a member line (20+ chars) or an 8-word run of member text. */
export function copyRefusals(text, guard) {
  const lines = asSet(guard?.lines);
  const runs = asSet(guard?.runs);
  if (!lines || !runs) return ["copy: copy guard unavailable"];
  const words = normalize(text).split(" ").filter(Boolean);
  const reasons = [];
  // A normalized member line is whole words joined by single spaces, so it occurs in the text
  // exactly when one word window of the text equals it.
  outer: for (let i = 0; i < words.length; i++) {
    let window = "";
    for (let j = i; j < words.length; j++) {
      window = j === i ? words[j] : `${window} ${words[j]}`;
      if (window.length >= GUARD_LINE_CHARS && lines.has(hash8(window))) {
        reasons.push(`copy: repeats a line of a changed file: ${window}`);
        break outer;
      }
    }
  }
  for (let i = 0; i + GUARD_RUN_WORDS <= words.length; i++) {
    const run = words.slice(i, i + GUARD_RUN_WORDS).join(" ");
    if (runs.has(hash8(run))) {
      reasons.push(`copy: repeats an 8-word run of a changed file: ${run}`);
      break;
    }
  }
  return reasons;
}
