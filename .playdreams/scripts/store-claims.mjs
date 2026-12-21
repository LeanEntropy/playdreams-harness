// store-claims — every feature the store listing names must exist in the GDD. A store page that
// advertises a feature the game does not ship is a rejection risk and a broken promise, so
// `store-deploy validate` blocks on it. Deterministic, never model-based:
//   claims     = bullet lines of the en-* long-description fields (Play full_description; Apple
//                description + promotional_text). Bullets are where listings name features; prose
//                and other locales are not scanned (they would only raise false positives).
//   vocabulary = GDD headings, bold list labels and "feature" table cells, plus feature-doc titles,
//                bold labels and declared aliases (`**Aliases:** a, b` or frontmatter `aliases:`).
//                Anything under an "Out of scope" / "Non-goals" heading is excluded.
//   match      = all content tokens of one vocabulary term appear in the claim (normalized: case,
//                accents, punctuation, plurals, -ing). A claim made only of generic words (the
//                built-in list + `.playdreams/var/dani/claim-allowlist.txt`) passes as generic.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const ALLOWLIST_PATH = ".playdreams/var/dani/claim-allowlist.txt";
const CLAIM_FIELDS = new Set(["fullDescription", "description", "promotionalText"]);
const STOP = new Set(
  "a an the and or of with for to in on at by from your you yours our its it is are be as into over up out this that these those all any every each new more most than so just".split(
    " ",
  ),
);
// Words that frame a feature rather than name it ("Core matching loop" names "matching"). They are
// dropped from vocabulary terms; a term left empty ("Open questions", "Game modes") is dropped.
const STRUCTURAL = new Set(
  "feature system pillar overview summary status open question scope appendix reference note goal document design game gdd section introduction table content misc id acceptance criteria detail core loop main basic mechanic mode".split(
    " ",
  ),
);
// Marketing words that name no feature. A claim whose content is only these passes as generic.
const GENERIC = new Set(
  "play game fun relax calm cozy casual simple easy learn hard master beautiful stunning gorgeous charming cute graphic visual addictive satisfying enjoy hour endless family friendly kid age everyone anyone anytime anywhere moment break time quick short best great amazing awesome perfect ultimate brain mind smooth intuitive experience lover fan genre classic unique delightful polished free download now today get start join".split(
    " ",
  ),
);
const OUT_OF_SCOPE = /\b(out of scope|non[- ]?goals?|not in scope|cut|won'?t have|deferred)\b/i;
const BULLET = /^\s*(?:[-*+•·●○◆◇▪▫■□★☆✓✔►▶➤→–—]|\d+[.)]|\p{Extended_Pictographic}️?)\s*(.*\S)/u;

function stem(t) {
  if (t.length > 5 && t.endsWith("ing")) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith("ies")) return `${t.slice(0, -3)}y`;
  if (t.length > 3 && /(s|x|z|ch|sh)es$/.test(t)) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1);
  return t;
}

/** Normalized content tokens (stopwords dropped). */
export function tokens(text) {
  return String(text ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/'s\b/g, "")
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !STOP.has(t))
    .map(stem);
}

function cleanTerm(raw) {
  return String(raw)
    .replace(/[*_`]/g, "")
    .replace(/^\s*(?:\d+(?:\.\d+)*\.?\s+)/, "") // "3.2 Tray"
    .replace(/^\s*[A-Z][A-Z0-9]*-[A-Z0-9-]+\s*[—–:-]+\s*/, "") // "F-STREAK — Daily streak"
    .trim();
}

/** A raw term plus its parts (split on , ; / & + and parentheses), each as a token list. */
function expandTerm(raw) {
  const whole = cleanTerm(raw);
  const parts = [whole, ...whole.split(/[,;/&+()—–:]|\band\b/i)];
  return parts
    .map((p) => tokens(p).filter((t) => !/^v?\d+$/.test(t) && !STRUCTURAL.has(t)))
    .filter((ts) => ts.length);
}

function aliasList(line) {
  const m = /^\s*(?:[-*+]\s*)?\**aliases\**\s*:\**\s*(.+)$/i.exec(line);
  if (!m) return null;
  return m[1]
    .replace(/^\[|\]$/g, "")
    .split(/[,;]/)
    .map((s) => s.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

/** Raw vocabulary terms from one markdown document (`featureDoc`: a docs/features/*.md file). */
export function termsFromMarkdown(text, { featureDoc = false } = {}) {
  const out = [];
  const lines = String(text ?? "").split(/\r?\n/);
  let skipBelow = 0; // heading level whose subtree is out of scope (0 = none)
  let table = null; // { cols: index[] } for a table with a feature-like column
  let inFront = lines[0]?.trim() === "---";
  let frontAliases = false;
  for (const [i, line] of lines.entries()) {
    if (inFront) {
      if (i > 0 && line.trim() === "---") {
        inFront = false;
        continue;
      }
      const item = /^\s+-\s+(.+)$/.exec(line);
      if (item) {
        if (frontAliases) out.push(item[1].trim().replace(/^["']|["']$/g, ""));
        continue;
      }
      const kv = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
      frontAliases = !!kv && /^aliases$/i.test(kv[1]) && !kv[2].trim();
      if (kv && /^aliases$/i.test(kv[1]) && kv[2].trim())
        out.push(...aliasList(`aliases: ${kv[2]}`));
      else if (kv && /^(title|name)$/i.test(kv[1]) && kv[2].trim())
        out.push(kv[2].trim().replace(/^["']|["']$/g, ""));
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      const level = h[1].length;
      table = null;
      if (skipBelow && level > skipBelow) continue;
      skipBelow = OUT_OF_SCOPE.test(h[2]) ? level : 0;
      if (skipBelow) continue;
      // GDD: every heading but the H1 (the game's title names no feature). Feature doc: only its H1.
      if (featureDoc ? level === 1 : level > 1) out.push(h[2]);
      continue;
    }
    if (skipBelow) continue;
    const aliases = aliasList(line);
    if (aliases) {
      out.push(...aliases);
      continue;
    }
    const label = /^\s*(?:[-*+]|\d+[.)])?\s*\*\*([^*]+?):?\*\*\s*:?/.exec(line);
    if (label && !/^status$/i.test(label[1].trim())) out.push(label[1]);
    if (/^\s*\|/.test(line)) {
      const cells = line
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      if (!table) {
        const cols = cells
          .map((c, ci) => (/feature|name|system|mechanic|mode/i.test(c) ? ci : -1))
          .filter((ci) => ci >= 0);
        table = { cols };
        continue;
      }
      for (const ci of table.cols) if (cells[ci]) out.push(cells[ci]);
    } else table = null;
  }
  return out;
}

/** The project's vocabulary: [{ term, tokens[][] , source }]. Null when there is no GDD. */
export function loadVocabulary(projectDir) {
  const gdd = path.join(projectDir, "docs", "GDD.md");
  if (!existsSync(gdd)) return null;
  const vocab = [];
  const add = (text, source, opts) => {
    for (const term of termsFromMarkdown(text, opts)) {
      const toks = expandTerm(term);
      if (toks.length) vocab.push({ term: cleanTerm(term), tokens: toks, source });
    }
  };
  add(readFileSync(gdd, "utf8"), "docs/GDD.md");
  const fdir = path.join(projectDir, "docs", "features");
  let files = [];
  try {
    files = readdirSync(fdir).filter((f) => f.endsWith(".md") && !f.startsWith("_"));
  } catch {
    /* no feature docs */
  }
  for (const f of files.sort())
    add(readFileSync(path.join(fdir, f), "utf8"), `docs/features/${f}`, { featureDoc: true });
  return vocab;
}

/** Allowlisted generic phrases (one per line, `#` comments), as token lists. */
export function loadAllowlist(projectDir) {
  const p = path.join(projectDir, ALLOWLIST_PATH);
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*$/, "").trim())
    .filter(Boolean)
    .map(tokens)
    .filter((ts) => ts.length);
}

/** Bullet claims from gathered listing fields: [{ text, file, line, locale }]. */
export function extractClaims(spec, present) {
  const out = [];
  for (const f of spec.fields) {
    if (!CLAIM_FIELDS.has(f.key)) continue;
    for (const [loc, v] of Object.entries(present?.fields?.[f.key]?.locales ?? {})) {
      if (!/^en(-|$)/i.test(loc)) continue;
      const file = path.posix.join(spec.metadataDir.replace(/\\/g, "/"), loc, f.file);
      for (const [i, line] of String(v.text ?? "")
        .split(/\r?\n/)
        .entries()) {
        const m = BULLET.exec(line);
        if (m && /[a-z]/i.test(m[1]))
          out.push({ text: m[1].trim(), file, line: i + 1, locale: loc });
      }
    }
  }
  return out;
}

/** Pure: which feature (if any) a claim names, or "generic". */
export function matchClaim(text, vocab, allow = []) {
  const claim = tokens(text);
  const set = new Set(claim);
  for (const v of vocab)
    for (const ts of v.tokens)
      if (ts.every((t) => set.has(t))) return { matched: v.term, source: v.source };
  let rest = claim;
  for (const phrase of allow) {
    if (phrase.every((t) => set.has(t))) rest = rest.filter((t) => !phrase.includes(t));
  }
  if (rest.every((t) => GENERIC.has(t) || /^\d+$/.test(t))) return { matched: "generic" };
  return null;
}

export function fixHint(c) {
  return (
    `"${c.text}" (${c.file}:${c.line}) names no feature in docs/GDD.md or docs/features/*.md. ` +
    `Resolve it one way: (1) if the game ships it under another name, have Civi add an alias to that feature doc ` +
    `(\`**Aliases:** ${c.text.slice(0, 40)}\` — feature docs are Civi's, request it via nextSteps); ` +
    `(2) if the phrase is generic marketing, not a feature, add it to ${ALLOWLIST_PATH}; ` +
    `(3) otherwise remove the claim from the listing.`
  );
}

/** Impure: the `storeClaims` checklist item for store-deploy validate. Required; fails on any unmatched claim. */
export function claimsItem({ spec, present, projectDir }) {
  const claims = extractClaims(spec, present);
  const base = { key: "storeClaims", kind: "claims", required: true, verify: false };
  const vocab = loadVocabulary(projectDir);
  if (!vocab)
    return {
      ...base,
      status: claims.length ? "manual" : "ok",
      detail: claims.length
        ? `unverifiable: no docs/GDD.md under ${projectDir} — ${claims.length} listing claim(s) not traced`
        : "no bullet claims in the listing",
    };
  const allow = loadAllowlist(projectDir);
  const unmatched = claims.filter((c) => !matchClaim(c.text, vocab, allow));
  return {
    ...base,
    status: unmatched.length ? "fail" : "ok",
    detail: unmatched.length
      ? `${unmatched.length} of ${claims.length} listing claim(s) name no GDD feature`
      : `${claims.length} listing claim(s) trace to the GDD`,
    unmatched: unmatched.map((c) => ({
      claim: c.text,
      file: c.file,
      line: c.line,
      fix: fixHint(c),
    })),
  };
}
