// Studio chat answers (plan G5), over one message object of the chat store.
//   - First answer wins: the first chat_reply or chat_ask on an artist message moves it to
//     `answered` and records the answering link (answeredBy) with its time. A later reply or ask from
//     any other link is refused ALREADY_ANSWERED, naming who and when. The answering link may add
//     follow-ups; a follow-up never changes state.
//   - A retry from the answering link with the same text (a lost response) returns the stored
//     result with `duplicate: true` and posts nothing.
//   - State and answer are one log record: the `answered` snapshot carries answeredBy, answeredAt
//     and the answer's digest, so a restored host still refuses a second answerer and a retry.
//   - Stranded claims: a message claimed (or confirmed) but not answered by a link whose process is
//     gone goes back to the router with reason `owner-gone`; an answered message never moves.
import { createHash } from "node:crypto";
import { fail } from "./chat-input.mjs";

const READING = new Set(["claimed", "confirmed"]);
export const digestOf = (kind, text) =>
  createHash("sha256")
    .update(`${kind}\n${String(text ?? "")}`)
    .digest("hex");

/**
 * Before a reply/ask from `linkId` lands on `m`: → { duplicate } (true: the same answer again, post
 * nothing) or throws ALREADY_ANSWERED when another link answered first.
 */
export function answerCheck(m, linkId, kind, text) {
  if (m.state !== "answered" || !m.answeredBy) return { duplicate: false };
  if (m.answeredBy !== linkId)
    throw fail(
      409,
      "ALREADY_ANSWERED",
      `already answered by another session (${m.answeredBy}) at ${m.answeredAt}`,
    );
  return { duplicate: m.answerDigest === digestOf(kind, text) };
}

/** Record the first answer on `m` (the store then writes the `answered` snapshot). */
export function recordAnswer(m, linkId, kind, text, at) {
  if (m.answeredBy) return false;
  Object.assign(m, { answeredBy: linkId, answeredAt: at, answerDigest: digestOf(kind, text) });
  return true;
}

/** The answer fields a snapshot carries, so a restore keeps first-answer-wins. */
export const answerFields = (m) =>
  m.answeredBy
    ? { answeredBy: m.answeredBy, answeredAt: m.answeredAt, answerDigest: m.answerDigest }
    : {};

/** Is `m` a stranded claim of `linkId` (claimed or confirmed, unanswered)? */
export const strandedBy = (m, linkId) => m.targetLinkId === linkId && READING.has(m.state);

/** Free a stranded claim for the router: the old owner joins `former` (its late reply is REASSIGNED). */
export function release(m) {
  if (m.targetLinkId) m.former.add(m.targetLinkId);
  m.targetLinkId = null;
  m.held = null;
}
