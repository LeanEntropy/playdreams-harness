// Test kit for the project index (art-index-refresh): a fake repository on the real filesystem —
// a primary tree plus linked worktrees with real `.git` metadata (so art-project resolves them),
// a commit model, and a `runGit` that answers the git commands art-checkout-git.mjs and the
// listing job run, from that model. No git binary. Git ids are real blob ids of the content.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathKey } from "../art-registry.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const CTX = { gameDir: "Game", gameDirMode: "subdir", devRepo: false };
export const blobId = (content) => {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf]))
    .digest("hex");
};
export const shaOf = (content) => createHash("sha256").update(String(content)).digest("hex");

export function put(root, rel, content, mtimeSec) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
  if (mtimeSec !== undefined) utimesSync(p, mtimeSec, mtimeSec);
}
export const drop = (root, rel) => rmSync(join(root, rel), { force: true });

/**
 * makeRepo() → { base, home, commit(name, parents, tree), worktree(name, head), setHead(name, c),
 * removeWorktree(name), runGit, calls, ignore: Set<rel>, stall }. `tree` is { rel: content }.
 */
export function makeRepo(prefix = "art-index-") {
  const base = makeTempDir(prefix);
  const home = join(base, "home");
  const common = join(home, ".git");
  mkdirSync(join(common, "logs"), { recursive: true });
  const commits = new Map();
  const wts = new Map(); // name → { root, head }
  const calls = [];
  const repo = { base, home, calls, ignore: new Set(), stall: false, head: null };
  let logN = 0;
  const bumpLog = (dir) => {
    mkdirSync(join(dir, "logs"), { recursive: true });
    writeFileSync(join(dir, "logs", "HEAD"), "x".repeat(++logN));
  };
  repo.commit = (name, parents, tree) => {
    const id = createHash("sha1").update(`commit:${name}`).digest("hex");
    commits.set(id, { parents, tree });
    return id;
  };
  repo.setHome = (c) => {
    repo.head = c;
    writeFileSync(join(common, "HEAD"), `${c}\n`);
    bumpLog(common);
  };
  repo.worktree = (name, head) => {
    const root = join(base, name);
    const admin = join(common, "worktrees", name);
    mkdirSync(admin, { recursive: true });
    mkdirSync(root, { recursive: true });
    writeFileSync(join(admin, "gitdir"), `${join(root, ".git")}\n`);
    writeFileSync(join(admin, "commondir"), "../..\n");
    writeFileSync(join(root, ".git"), `gitdir: ${admin}\n`);
    wts.set(name, { root, head });
    repo.setHead(name, head);
    return root;
  };
  repo.setHead = (name, c) => {
    wts.get(name).head = c;
    const admin = join(common, "worktrees", name);
    writeFileSync(join(admin, "HEAD"), `${c}\n`);
    bumpLog(admin);
  };
  repo.removeWorktree = (name) => {
    rmSync(join(common, "worktrees", name), { recursive: true, force: true });
    rmSync(wts.get(name).root, { recursive: true, force: true });
    wts.delete(name);
  };
  const anc = (c) => {
    const seen = new Set();
    const stack = [c];
    while (stack.length) {
      const x = stack.pop();
      if (seen.has(x) || !commits.has(x)) continue;
      seen.add(x);
      stack.push(...commits.get(x).parents);
    }
    return seen;
  };
  const answer = (args, { cwd, input }) => {
    const [cmd] = args;
    if (cmd === "worktree") {
      let out = `worktree ${home}\nHEAD ${repo.head}\nbranch refs/heads/main\n\n`;
      for (const [name, w] of wts)
        out += `worktree ${w.root}\nHEAD ${w.head}\nbranch refs/heads/${name}\n\n`;
      return out;
    }
    if (cmd === "merge-base") {
      const heads = args.filter((a) => /^[0-9a-f]{40}$/.test(a));
      const sets = heads.map(anc);
      const common = [...sets[0]].filter((c) => sets.every((s) => s.has(c)));
      const best = common.filter((c) => !common.some((o) => o !== c && anc(o).has(c)));
      if (!best.length) throw Object.assign(new Error("no base"), { code: 1 });
      return `${best.join("\n")}\n`;
    }
    if (cmd === "rev-list") {
      const inc = args.filter((a) => /^[0-9a-f]{40}$/.test(a));
      const exc = new Set(
        args.filter((a) => a.startsWith("^")).flatMap((a) => [...anc(a.slice(1))]),
      );
      const all = new Set(inc.flatMap((c) => [...anc(c)]));
      return [...all]
        .filter((c) => !exc.has(c))
        .map((c) => [c, ...commits.get(c).parents].join(" "))
        .join("\n");
    }
    if (cmd === "ls-tree") {
      const t = commits.get(args.at(-1))?.tree ?? {};
      return Object.entries(t)
        .map(([rel, c]) => `100644 blob ${blobId(c)}\t${rel}\0`)
        .join("");
    }
    if (cmd === "hash-object") {
      const rels = String(input).split("\n").filter(Boolean);
      return rels.map((r) => `${blobId(readFileSync(join(cwd, r)))}\n`).join("");
    }
    if (cmd === "check-ignore") {
      const hits = String(input)
        .split("\0")
        .filter((r) => r && repo.ignore.has(r));
      if (!hits.length) throw Object.assign(new Error("none"), { code: 1 });
      return hits.map((r) => `${r}\0`).join("");
    }
    if (cmd === "log") {
      const range = args.find((a) => a.includes(".."));
      const [from, to] = range.split("..");
      const skip = anc(from);
      let out = "";
      for (const c of anc(to)) {
        if (skip.has(c)) continue;
        const { tree, parents } = commits.get(c);
        const prev = commits.get(parents[0])?.tree ?? {};
        for (const rel of new Set([...Object.keys(tree), ...Object.keys(prev)])) {
          if (tree[rel] === prev[rel]) continue;
          const dst = rel in tree ? blobId(tree[rel]) : "0".repeat(40);
          out += `${c}\0:100644 100644 ${"1".repeat(40)} ${dst} ${rel in tree ? "M" : "D"}\0${rel}\0`;
        }
      }
      return out;
    }
    throw new Error(`fake git: unknown ${args.join(" ")}`);
  };
  repo.runGit = (args, opts = {}) => {
    calls.push(args.join(" "));
    if (repo.stall) return new Promise(() => {});
    return Promise.resolve().then(() => answer(args, opts));
  };
  return repo;
}

// ---- pure fold inputs (art-index.test.mjs, art-index-default.test.mjs) ----

export const S = (c) => `s-${c}`; // sha256 of content c (stand-in)
export const G = (c) => `g-${c}`; // git id of content c (stand-in)
export const MAIN = { id: "w-main", root: "/r/main", head: "c-canon", primary: true };
export const wt = (n, head) => ({
  id: `w-${String(n).repeat(12)}`,
  root: `/r/${n}`,
  head,
  primary: false,
});
export const files = (obj) =>
  new Map(
    Object.entries(obj).map(([rel, [c, mtimeMs = 1000]]) => [
      pathKey(rel),
      { rel, size: c.length, mtimeMs, sha256: S(c) },
    ]),
  );
export const tree = (obj) => new Map(Object.entries(obj).map(([rel, c]) => [pathKey(rel), G(c)]));
export const after = (ids, deleted = false) => ({ ids: new Set(ids), deleted });

/** One canonical tree + linked checkouts: [{ co, files, head tree, base, base tree, after }]. */
export function world({ canon, linked, changes = null, ignored = {} }) {
  const scans = new Map([["w-main", { complete: true, files: files(canon) }]]);
  const graph = new Map();
  const trees = new Map([
    ["c-canon", tree(Object.fromEntries(Object.entries(canon).map(([r, [c]]) => [r, c])))],
  ]);
  const ids = new Map();
  for (const l of linked) {
    const fs = files(l.files);
    scans.set(l.co.id, { complete: l.complete !== false, files: fs });
    graph.set(l.co.head, { bases: [l.base], after: new Set(l.after ?? []) });
    trees.set(l.co.head, tree(l.head));
    trees.set(l.base, tree(l.baseTree));
    const idMap = {};
    for (const f of fs.values()) idMap[f.rel] = [f.size, f.mtimeMs, G(l.files[f.rel][0])];
    ids.set(l.co.id, { ids: idMap, answers: ignored[l.co.id] ?? {}, ignoreStale: false });
  }
  return {
    canonicalHead: "c-canon",
    checkouts: [MAIN, ...linked.map((l) => l.co)],
    scans,
    gitFacts: { graph, trees, changes, ids },
  };
}
