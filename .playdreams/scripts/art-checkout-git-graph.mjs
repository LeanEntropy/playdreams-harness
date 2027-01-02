// Pure commit-graph math for art-checkout-git.mjs commitGraph (plan 2026-11-18 §6). Input: the
// `rev-list --parents <heads> ^<octopus bases>` lines plus the octopus bases themselves. Every
// pairwise merge-base of the canonical head and a checkout head lies in that walked set or IS an
// octopus base (anything below an octopus base has a better common ancestor), and every commit of
// `base..canonical` is in the walked set. Commits that appear only as parents and are not octopus
// bases sit below an octopus base: they are dropped, never treated as candidates.

/** `rev-list --parents` output → Map<commit, parents[]>. */
export function parseParents(text) {
  const parents = new Map();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const ids = line.trim().split(/\s+/).filter(Boolean);
    if (ids.length) parents.set(ids[0], ids.slice(1));
  }
  return parents;
}

/** Every member commit reachable from `starts` (inclusive), walking only member commits. */
function reach(starts, parents, isMember) {
  const seen = new Set();
  const stack = starts.filter(isMember);
  while (stack.length) {
    const c = stack.pop();
    if (seen.has(c)) continue;
    seen.add(c);
    for (const p of parents.get(c) ?? []) if (isMember(p) && !seen.has(p)) stack.push(p);
  }
  return seen;
}

/** Best common ancestors (`git merge-base --all a b`) within the member set. */
function mergeBases(ancA, ancB, parents, isMember) {
  const common = [...ancA].filter((c) => ancB.has(c));
  if (!common.length) return [];
  const startParents = common.flatMap((c) => parents.get(c) ?? []);
  const dominated = reach(startParents, parents, isMember);
  return common.filter((c) => !dominated.has(c)).sort();
}

/**
 * @param {string} canonicalHead
 * @param {string[]} heads checkout heads (the canonical head may be among them)
 * @param {Map<string,string[]>} parents walked commits → parents
 * @param {string[]} octopus the octopus merge-bases excluded from the walk ([] when unrelated)
 * @returns {Map<string, { bases: string[], after: Set<string> }>}
 */
export function computeGraph(canonicalHead, heads, parents, octopus) {
  const octo = new Set(octopus);
  const isMember = (c) => parents.has(c) || octo.has(c);
  const memo = new Map();
  const anc = (c) => {
    if (!memo.has(c)) memo.set(c, reach([c], parents, isMember));
    return memo.get(c);
  };
  const ancC = anc(canonicalHead);
  const out = new Map();
  for (const head of new Set(heads)) {
    const bases = mergeBases(ancC, anc(head), parents, isMember);
    const below = reach(bases, parents, isMember);
    const after = new Set(bases.length ? [...ancC].filter((c) => !below.has(c)) : []);
    out.set(head, { bases, after });
  }
  return out;
}
