// build-findings — what the harness noticed about a build. A finding never stops a build: it is a WARNING,
// one line each, the most important first. What must not reach a store is refused at the upload, which
// reads the same checks from the build's records.

/** How much a finding matters, smallest first. */
export const RANK = { ship: 1, broken: 2, art: 3, setup: 4, unchecked: 5 };

const oneLine = (text) =>
  String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join(" ");

const MAX_LINES = 10;

/** The failed rows of a check as findings, at most ten and a count of the rest. */
export function rowFindings(rank, texts) {
  const out = texts.slice(0, MAX_LINES).map((text) => ({ rank, text }));
  const more = texts.length - MAX_LINES;
  if (more > 0) out.push({ rank, text: `and ${more} more like the last one` });
  return out;
}

/** One line for art nobody approved. `items` come from placeholder-verify.mjs. */
export function artFinding({ items = [], reason }) {
  const names = [...new Set(items.map((i) => i.sourcePath ?? i.path).filter(Boolean))];
  if (!names.length) return { rank: RANK.art, text: `art: ${reason}` };
  const some = names.slice(0, 3).join(", ") + (names.length > 3 ? ", ..." : "");
  return { rank: RANK.art, text: `${items.length} art file(s) without an approval: ${some}` };
}

/** The release rules (release-policy.mjs) that did not pass, without those in `said`. */
export function policyFindings(policy, said = []) {
  const left = policy.missing.filter((m) => !said.includes(m.id));
  return left.map(({ label, reason }) => ({
    rank: RANK.setup,
    text: `${label}: ${reason.replace(/ The user can approve a release override[^.]*\./, "")}`,
  }));
}

/** → { add(rank, text), list(), serious(), print() }. `warn` prints one line. */
export function buildFindings({ tag, warn = console.error }) {
  const all = [];
  const list = () => all.toSorted((a, b) => a.rank - b.rank).map((f) => f.text);
  return {
    add(rank, text) {
      const line = oneLine(text);
      if (line && !all.some((f) => f.text === line)) all.push({ rank, text: line });
    },
    list,
    /** Those that a store upload must not ignore. */
    serious: () => all.filter((f) => f.rank <= RANK.broken).map((f) => f.text),
    /** After the build, whether it worked (`built`) or not. */
    print({ built = false } = {}) {
      for (const text of list()) warn(`[${tag}] WARNING: ${text}`);
      if (built && all.length)
        warn(
          `[${tag}] built, with ${all.length} warning(s). A store upload checks this build again.`,
        );
    },
  };
}
