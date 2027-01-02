// Per-checkout git facts for art-checkout-git.mjs (plan 2026-11-18 §5, §6): git ids of working
// files (cached by size+mtime) and ignore answers (cached until that checkout's index, .gitignore
// or info/exclude stat changes, or a Rescan passes `fresh`), kept in <checkoutId>.git.json.
import * as nodeFs from "node:fs";
import { join, resolve } from "node:path";
import { checkoutsDir, failedAnswer, publish, readJson, runTimed } from "./art-checkout-git-io.mjs";

const memo = new Map();
/** Test seam: forget the in-process facts (disk caches stay). */
export const clearFactsMemo = () => memo.clear();
const run = (o, cwd, args, input) =>
  runTimed(o.runGit, args, { timeoutMs: o.timeoutMs, cwd, input });
const own = (obj, k) => Object.hasOwn(obj, k);

function factsOf(checkout, opts) {
  const mk = `${opts.home ?? ""}\0${checkout.id}`;
  if (!memo.has(mk)) {
    const stored = opts.home
      ? readJson(join(checkoutsDir(opts.home), `${checkout.id}.git.json`), opts.fsLike)
      : null;
    const ok = stored?.v === 1 && stored.root === checkout.root;
    memo.set(
      mk,
      ok ? stored : { v: 1, root: checkout.root, ids: {}, ignore: { sig: "", answers: {} } },
    );
  }
  return memo.get(mk);
}

function saveFacts(checkout, facts, opts) {
  if (opts.home && /^w-[0-9a-z]+$/.test(String(checkout.id)))
    publish(opts.home, `${checkout.id}.git.json`, () => facts, opts);
}

const statOf = (fsLike, p) => {
  try {
    return fsLike.statSync(p);
  } catch {
    return null;
  }
};

function readText(fsLike, p) {
  try {
    return String(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

/** What git would store for each working file (`hash-object --stdin-paths`: eol + filters). */
export async function gitIds(checkout, rels, opts = {}) {
  const fsLike = opts.fsLike ?? nodeFs;
  const facts = factsOf(checkout, opts);
  const out = new Map();
  const need = [];
  for (const rel of new Set(rels ?? [])) {
    if (!rel || rel.includes("\n")) continue;
    const st = statOf(fsLike, join(checkout.root, rel));
    if (!st?.isFile()) continue;
    const hit = own(facts.ids, rel) ? facts.ids[rel] : null;
    if (hit && hit[0] === st.size && hit[1] === st.mtimeMs) out.set(rel, hit[2]);
    else need.push([rel, st]);
  }
  if (!need.length) return out;
  let lines;
  try {
    const input = `${need.map(([r]) => r).join("\n")}\n`;
    const text = await run(opts, checkout.root, ["hash-object", "--stdin-paths"], input);
    lines = text.split(/\r?\n/).filter(Boolean);
  } catch {
    return failedAnswer(out);
  }
  if (lines.length !== need.length) return failedAnswer(out);
  need.forEach(([rel, st], i) => {
    facts.ids[rel] = [st.size, st.mtimeMs, lines[i]];
    out.set(rel, lines[i]);
  });
  saveFacts(checkout, facts, opts);
  return out;
}

/** Stat signature of what decides ignore answers: the checkout's index, `.gitignore`, info/exclude. */
export function ignoreSignature(root, fsLike = nodeFs) {
  const dotGit = join(root, ".git");
  let admin = dotGit;
  let common = dotGit;
  if (!statOf(fsLike, dotGit)?.isDirectory()) {
    const gd = /^gitdir:\s*(.+?)\s*$/m.exec(String(readText(fsLike, dotGit)))?.[1];
    admin = gd ? resolve(root, gd) : dotGit;
    const cd = readText(fsLike, join(admin, "commondir"));
    common = cd ? resolve(admin, cd.trim()) : admin;
  }
  const s = (p) => {
    const st = statOf(fsLike, p);
    return st ? `${st.size}:${st.mtimeMs}` : "-";
  };
  return [
    s(join(admin, "index")),
    s(join(root, ".gitignore")),
    s(join(common, "info", "exclude")),
  ].join("|");
}

/** Which of `rels` git ignores in this checkout (`check-ignore --stdin -z`; tracked → not ignored). */
export async function ignoredIn(checkout, rels, opts = {}) {
  const fsLike = opts.fsLike ?? nodeFs;
  const facts = factsOf(checkout, opts);
  const sig = ignoreSignature(checkout.root, fsLike);
  if (opts.fresh || facts.ignore.sig !== sig) facts.ignore = { sig, answers: {} };
  const answers = facts.ignore.answers;
  const list = [...new Set(rels ?? [])].filter((r) => r && !r.includes("\0"));
  const need = list.filter((r) => !own(answers, r));
  if (need.length) {
    let hits = [];
    try {
      const args = ["check-ignore", "--stdin", "-z"];
      hits = (await run(opts, checkout.root, args, `${need.join("\0")}\0`))
        .split("\0")
        .filter(Boolean);
    } catch (e) {
      // exit 1 = nothing ignored; anything else is a failure
      if (e?.code !== 1) return failedAnswer(new Set(list.filter((r) => answers[r] === true)));
    }
    const hit = new Set(hits);
    for (const r of need) answers[r] = hit.has(r);
    saveFacts(checkout, facts, opts);
  }
  return new Set(list.filter((r) => answers[r] === true));
}
