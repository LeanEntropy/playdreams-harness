// Studio chat input checks for the agent-facing chat_reply / chat_ask payloads: required fields,
// length caps and the art-id shape. Pure; the chat store runs them before any state change.
const MAX_REPLY = 16_000;
const MAX_QUESTION = 2000;
const MAX_OPTIONS = 10;
const MAX_OPTION = 200;
const ART_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

export const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

/** chat_reply: non-empty text (capped) and up to 20 well-formed art ids. */
export function replyInput({ text, artIds } = {}) {
  if (typeof text !== "string" || !text) throw fail(400, "BAD_REPLY", "a reply needs text");
  const ids = Array.isArray(artIds)
    ? artIds.filter((x) => typeof x === "string" && ART_ID_RE.test(x)).slice(0, 20)
    : [];
  return { text: text.slice(0, MAX_REPLY), artIds: ids };
}

/** chat_ask: a question (capped) and 1-10 non-blank options (each capped). */
export function askInput({ question, options } = {}) {
  const opts = Array.isArray(options)
    ? options.filter((o) => typeof o === "string" && o.trim()).map((o) => o.slice(0, MAX_OPTION))
    : [];
  if (typeof question !== "string" || !question || !opts.length || opts.length > MAX_OPTIONS)
    throw fail(400, "BAD_ASK", `chat_ask needs a question and 1-${MAX_OPTIONS} options`);
  return { question: question.slice(0, MAX_QUESTION), options: opts };
}

const IMAGE_RE = /^i-\d{3,6}$/;

/**
 * chat_reply `images`: collection result ids (i-NNN only, each record must exist), separate from
 * the registry `artIds`. A malformed or unknown id refuses the whole reply, so the session learns
 * at once instead of the owner seeing a broken card. At most 20, duplicates dropped.
 */
export function replyImages(images, exists) {
  if (images === undefined || images === null) return [];
  if (!Array.isArray(images) || images.length > 20)
    throw fail(400, "BAD_IMAGES", "images must be a list of at most 20 collection ids (i-NNN)");
  for (const id of images) {
    if (typeof id !== "string" || !IMAGE_RE.test(id))
      throw fail(
        400,
        "BAD_IMAGES",
        "images takes collection ids (i-NNN) only; use art_ids for registry art",
      );
    if (typeof exists !== "function" || !exists(id))
      throw fail(400, "BAD_IMAGES", `no collection image ${id}`);
  }
  return [...new Set(images)];
}
