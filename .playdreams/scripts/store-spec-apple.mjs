// Apple-only listing rules, appended to store-spec.evaluateChecklist for `spec.store === "apple"`.
// Pure: everything is decided from the `present` shape store-deploy.gatherPresent already builds.
//
// Two rules, both decidable from the repo, both things App Store Connect gets wrong silently:
//   keywords  — the 100-char field is one comma-separated list. A space after a comma is a wasted
//               char Apple still counts; a duplicate, or a term already in the name or subtitle,
//               is a wasted slot (Apple already indexes those words). A plural only warns: Apple's
//               matching of singular vs plural is not documented well enough to fail on.
//   appLevel  — the app-level files deliver reads from the metadata ROOT (not a locale dir).
//               Without them a listing push leaves the review contact and copyright blank.

export const KEYWORDS_BUDGET = 100;

export const APP_LEVEL_FILES = [
  "copyright.txt",
  "primary_category.txt",
  "review_information/email_address.txt",
  "review_information/first_name.txt",
  "review_information/last_name.txt",
  "review_information/phone_number.txt",
  "review_information/notes.txt",
];

// A plural, by the one rule both checks share: a trailing `s` on a word longer than 3, not `ss`.
const isPlural = (w) => w.length > 3 && w.endsWith("s") && !w.endsWith("ss");
const singular = (w) => (isPlural(w) ? w.slice(0, -1) : w);
const tokens = (text) =>
  (
    String(text ?? "")
      .toLowerCase()
      .match(/[a-z0-9']+/g) ?? []
  ).map(singular);

// Pure: the keyword field's problems. `fails` are rule violations, `warns` advisory; `charsLeft` is
// what remains of the budget (negative when over). A file's trailing line ending is not content.
export function keywordProblems(keywordsText, { name = "", subtitle = "" } = {}) {
  const text = String(keywordsText ?? "").replace(/(\r?\n)+$/, "");
  const fails = [];
  const warns = [];
  if (/\s,|,\s/.test(text)) fails.push("whitespace next to a comma (it counts against the budget)");
  if (/^\s|\s$/.test(text)) fails.push("whitespace at the start or end of the field");
  const terms = text.split(",");
  if (text && terms.some((t) => t.trim() === ""))
    fails.push("an empty term (doubled or trailing comma)");
  const seen = new Set();
  const taken = new Set([...tokens(name), ...tokens(subtitle)]);
  for (const raw of terms) {
    const term = raw.trim().toLowerCase();
    if (!term) continue;
    if (seen.has(term)) fails.push(`duplicate term "${term}"`);
    seen.add(term);
    if (taken.has(singular(term))) fails.push(`"${term}" is already in the name or subtitle`);
    if (!term.includes(" ") && isPlural(term)) warns.push(`"${term}" is a plural`);
  }
  return { fails, warns, charsLeft: KEYWORDS_BUDGET - [...text].length };
}

const textOf = (present, key, loc) => present.fields?.[key]?.locales?.[loc]?.text ?? "";

// Pure: the Apple listing items, in the item shape evaluateChecklist emits. `keywords` is not a
// required field, so its failures show but do not block (summarize blocks required items only);
// `appLevel` is required and blocks.
export function appleListingItems({ present = {} } = {}) {
  const items = [];
  const kwLocales = Object.keys(present.fields?.keywords?.locales ?? {}).sort();
  const fails = [];
  const notes = [];
  for (const loc of kwLocales) {
    const r = keywordProblems(textOf(present, "keywords", loc), {
      name: textOf(present, "name", loc),
      subtitle: textOf(present, "subtitle", loc),
    });
    fails.push(...r.fails.map((f) => `${loc}: ${f}`));
    notes.push(...r.warns.map((w) => `${loc}: ${w}`), `${loc}: ${r.charsLeft} chars left`);
  }
  const kwStatus = !kwLocales.length
    ? "absent-optional"
    : fails.length
      ? "fail"
      : notes.some((n) => !/chars left$/.test(n))
        ? "warn"
        : "ok";
  items.push({
    key: "keywords",
    kind: "listing",
    required: false,
    verify: false,
    status: kwStatus,
    detail: kwLocales.length ? [...fails, ...notes].join("; ") : "optional, not provided",
  });
  const found = new Set(present.appLevel ?? []);
  const missing = APP_LEVEL_FILES.filter((f) => !found.has(f));
  items.push({
    key: "appLevel",
    kind: "listing",
    required: true,
    verify: false,
    status: missing.length ? "fail" : "ok",
    detail: missing.length
      ? `missing under the metadata root: ${missing.join(", ")}`
      : `${APP_LEVEL_FILES.length} app-level file(s)`,
  });
  return items;
}
