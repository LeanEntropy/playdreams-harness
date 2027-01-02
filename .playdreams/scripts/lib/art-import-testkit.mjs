// Fixtures for the Task 11 suites (cross-worktree reads, references, import): a settled fake-git
// scene (art-gallery-testkit gitScene) with a primary tree and two linked worktrees, a SYNC
// `git worktree list --porcelain` answer for the write-root resolver, and per-copy revisions.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { assetDeps, presentationRev } from "../art-asset-deps.mjs";
import { pathIdOf } from "../art-index.mjs";
import { pathKey } from "../art-registry.mjs";
import { resolveWriteTarget } from "../art-write-root.mjs";
import { gitScene, png } from "./art-gallery-testkit.mjs";

export const sha = (b) => createHash("sha256").update(b).digest("hex");
export const pid = (rel) => pathIdOf(pathKey(rel));

/**
 * Primary: hero.png (H1) + hero.png.import. w1: hero H2 + hero.json J2, and a worktree-only
 * new.png + new.json. w2: hero H2 with a DIFFERENT hero.json (J3).
 */
export async function importScene(prefix = "art-import-") {
  const b = {
    H1: png(1, 4, 4),
    H2: png(9, 4, 4),
    N: png(5, 3, 3),
    IMP: Buffer.from('[remap]\nsource_file="res://art/hero.png"\n'),
    J2: Buffer.from('{"frames":2}\n'),
    J3: Buffer.from('{"frames":3}\n'),
    NJ: Buffer.from('{"frames":1}\n'),
  };
  const s = await gitScene(
    prefix,
    { "art/hero.png": b.H1, "art/hero.png.import": b.IMP },
    {
      w1: { "art/hero.png": b.H2, "art/hero.json": b.J2, "art/new.png": b.N, "art/new.json": b.NJ },
      w2: { "art/hero.png": b.H2, "art/hero.json": b.J3 },
    },
  );
  const porcelain = [
    `worktree ${s.home}\nHEAD ${s.c1}\nbranch refs/heads/main\n`,
    ...Object.entries(s.roots).map(
      ([n, r]) => `worktree ${r}\nHEAD ${s.c1}\nbranch refs/heads/${n}\n`,
    ),
  ].join("\n");
  const runGit = () => porcelain;
  const target = (name) =>
    resolveWriteTarget(s.home, { workdir: name === "main" ? s.home : s.roots[name] }, { runGit });
  const root = (name) => (name === "main" ? s.home : s.roots[name]);
  const revIn = (name, rel, bytes) => presentationRev(sha(bytes), assetDeps(root(name), rel));
  return { ...s, b, runGit, target, root, revIn };
}

// The home's own derived state (checkout list, census, locks) names every root by design.
const DERIVED = /^\.playdreams\/var\/art\/(registry\/checkouts|locks|previews)(\/|$)/;

/** Every file under `root` (no .git, no derived home state) whose bytes contain `needle`. */
export function filesNaming(root, needle) {
  const hits = [];
  const forms = [needle, needle.replaceAll("\\", "/"), JSON.stringify(needle).slice(1, -1)];
  const walk = (dir) => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (n === ".git" || DERIVED.test(relative(root, p).replaceAll("\\", "/"))) continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (forms.some((f) => readFileSync(p).includes(f))) hits.push(relative(root, p));
    }
  };
  walk(root);
  return hits;
}
