// Where an image's human-readable name comes from, and how it becomes a filename tail.
//
// ONE source vocabulary, three consumers: the stored slug (frozen at creation), the record's
// displayName (mutable), and the download filename (re-derived at send time). All three derive
// from `describeSource`, so they can never disagree about WHICH text they describe — only about
// when it was taken, which is the one drift this design accepts and states.
import { assertImageId, assertSlug, RESERVED_NAMES } from "./sprite-studio-ids.mjs";

export const SLUG_MAX = 48;
export const DISPLAY_NAME_MAX = 120;
const PROMPT_HEAD = 120;

// The one spelling of the collection's directory name. paths() joins it against the store root
// and the image record embeds it in `file`; a second literal in either place is how the two
// quietly stop agreeing.
export const IMAGES_SUBDIR = "images";

/**
 * Every character that can terminate a header line, terminate a C string, or reorder rendered
 * text: C0 controls (CR, LF, NUL included), DEL and the C1 block (\p{Cc}); every format
 * character, which is where the bidi overrides live (\p{Cf}); lone surrogates (\p{Cs}); and
 * the two Unicode line/paragraph separators, which are neither Cc nor Cf.
 *
 * Applied at the ONE place the rule is defined, rather than at each consumer. `displayName` is
 * the value a download's Content-Disposition is built from (Task 36), so a control character
 * surviving here is a header-injection sink in whichever task writes that header — and that
 * will be a different agent reading a different brief. BOTH doors go through this rule: the
 * DERIVED path via `describeSource`, and the CALLER-SUPPLIED path via `newImageRecord`, which
 * imports `sanitizeText` rather than repeating the pattern.
 */
const STRIP_RE = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu;

/**
 * Truncate to at most `max` UTF-16 units WITHOUT splitting a surrogate pair. A naive slice
 * leaves a lone high surrogate, which survives `JSON.stringify` only because Node escapes it
 * and renders as a replacement character in every UI that shows the name.
 */
function capUnits(s, max) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const last = cut.charCodeAt(max - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/**
 * Strip the unsafe classes and trim. A non-string is not text and yields `""`; a caller that
 * must REFUSE a non-string tests its type before calling rather than reading `""` as a verdict.
 * This is the single exported spelling of the rule — `newImageRecord` imports it for the
 * caller-supplied `displayName` instead of repeating STRIP_RE.
 */
export function sanitizeText(v) {
  return typeof v === "string" ? v.replace(STRIP_RE, "").trim() : "";
}

const clean = sanitizeText;

/**
 * label -> prompt -> assetType, first non-empty wins. `""` when the caller supplied nothing.
 *
 * A non-string in any slot is IGNORED, not stringified: `String({})` is "[object Object]",
 * a description nobody wrote, and it would be slugged and stored as if someone had. `null`
 * and a missing argument are descriptions of nothing, not a TypeError — these are called with
 * whatever a request body carried. A slot made ONLY of stripped characters is empty too, so
 * it falls through to the next source instead of becoming a present-but-blank name.
 */
export function describeSource(src) {
  const { label, prompt, assetType } = src ?? {};
  const l = clean(label);
  if (l !== "") return l;
  const p = clean(prompt);
  if (p !== "") return capUnits(p, PROMPT_HEAD);
  return clean(assetType);
}

/**
 * The full derivation, in order, and the order is what makes it safe:
 *
 *   2. NFKD + strip combining marks — the only step that PRESERVES meaning (café -> cafe).
 *   3. lowercase.
 *   4. every run outside [a-z0-9] becomes ONE hyphen. This is an ALLOWLIST: the output alphabet
 *      is [a-z0-9-] by construction, so Unicode, bidi controls, homoglyphs, separators, `..`,
 *      NUL, control characters and a Windows trailing dot or space have nothing to escape into.
 *   5. trim hyphens; 6. truncate to 48, then trim a trailing hyphen the truncation may have left.
 *   6.5 a fold that lands EXACTLY on a reserved device name becomes the empty tail. "CON",
 *      "Aux" and "com1" are labels a person can reasonably type, and `assertSlug` refuses a
 *      reserved slug at the storage boundary — so without this step a valid label would be a
 *      hard BAD_ID at creation and, if one were ever stored, an unbuildable path forever. The
 *      empty tail is the answer the rule already has for "this description says nothing usable
 *      as a filename": a BARE id. No text is invented, and the assertion below still stands.
 *   7. ASSERT. A result outside SLUG_RE is a bug in steps 2-6, not an input to accept.
 */
export function slugFrom(src) {
  const folded = describeSource(src)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, "");
  return assertSlug(RESERVED_NAMES.has(folded) ? "" : folded);
}

export function displayNameFrom(src) {
  return capUnits(describeSource(src), DISPLAY_NAME_MAX);
}

/**
 * `i-012-goblin-scout.png`, or `i-012.png` when the description folded to nothing.
 *
 * Both halves are asserted here on every single call — including on the way OUT of a stored
 * record, because the store is gitignored and a record could have been hand-edited. The path
 * builder re-validates on every read and never trusts what it read.
 */
export function imageLeaf(imageId, slug) {
  assertImageId(imageId);
  assertSlug(slug);
  return slug === "" ? `${imageId}.png` : `${imageId}-${slug}.png`;
}
