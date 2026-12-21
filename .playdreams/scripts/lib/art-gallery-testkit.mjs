// Shared fixtures for the gallery API suites: a temp repo with a config, files, and a caller that
// drives handleGalleryApi with the Sprite Studio test request/response doubles.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clearGitMemo } from "../art-checkout-git.mjs";
import { handleGalleryApi } from "../art-gallery-api.mjs";
import { createGitJobs } from "../art-index-jobs.mjs";
import { refreshIndex, setIndexJobs } from "../art-index-refresh.mjs";
import { refreshArt } from "../art-registry-refresh.mjs";
import { encodePng } from "../png-codec.mjs";
import { makeRepo as makeIndexRepo } from "./art-index-testkit.mjs";
import { PAGE_KEY, PORT, request, res, TOKEN } from "./sprite-studio-api-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const png = (fill = 7, w = 2, h = 2) =>
  encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, fill) });

export function put(root, rel, buf) {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), buf);
}

export function makeRepo(prefix = "art-gallery-", files = {}) {
  const base = makeTempDir(prefix);
  const repoRoot = join(base, "repo");
  put(
    repoRoot,
    ".playdreams/config.json",
    JSON.stringify({ gameDir: "Game", gameDirMode: "subdir" }),
  );
  for (const [rel, buf] of Object.entries(files)) put(repoRoot, rel, buf);
  return { base, repoRoot, ctx: { repoRoot, port: PORT, token: TOKEN, pageKey: PAGE_KEY } };
}

/** Call one gallery route; `rest` is the part after /api/art-studio/. */
export async function call(ctx, method, rest, headers = {}, body) {
  const r = res();
  const req = request(method, `/api/art-studio/${rest}`, body, headers);
  const handled = await handleGalleryApi(req, r, ctx);
  let json = null;
  const isJson = String(r.headers?.["Content-Type"] ?? "").startsWith("application/json");
  if (isJson && typeof r.body === "string") json = JSON.parse(r.body);
  return { handled, status: r.statusCode, headers: r.headers ?? {}, body: r.body, json };
}

/** Labels without git: every checkout's own commit subject is this line. */
export const labelGit = (args) => (args[0] === "log" ? "Hero run animation\n" : "");

/** Refresh the project index until complete, letting the git queue drain between rounds. */
export async function settleIndex(root, jobs, max = 12) {
  let r;
  for (let i = 0; i < max; i++) {
    r = refreshIndex(root, { jobs, budgetMs: 5000 });
    await jobs.idle();
    if (r.complete) break;
  }
  return refreshIndex(root, { jobs, budgetMs: 5000 });
}

/**
 * A fake git repository (art-index-testkit) with `files` committed and on disk in the primary
 * tree, registered, and one linked worktree per `worktrees` entry ({ rel: bytes | null }: null =
 * deleted there, otherwise overlaid on `files`). The index is settled; the queue is registered.
 */
export async function gitScene(prefix, files = {}, worktrees = {}) {
  clearGitMemo();
  const repo = makeIndexRepo(prefix);
  const config = JSON.stringify({ gameDir: "Game", gameDirMode: "subdir" });
  put(repo.home, ".playdreams/config.json", config);
  const c1 = repo.commit("c1", [], files);
  repo.setHome(c1);
  for (const [rel, buf] of Object.entries(files)) put(repo.home, rel, buf);
  const roots = {};
  for (const [name, own] of Object.entries(worktrees)) {
    roots[name] = repo.worktree(name, c1);
    for (const [rel, buf] of Object.entries({ ...files, ...own }))
      if (buf !== null) put(roots[name], rel, buf);
  }
  refreshArt(repo.home, { budgetMs: 20000 });
  const jobs = createGitJobs({ runGit: repo.runGit, timeoutMs: 2000 });
  setIndexJobs(jobs);
  await settleIndex(repo.home, jobs);
  const ctxFor = (root) => ({
    repoRoot: root,
    port: PORT,
    token: TOKEN,
    pageKey: PAGE_KEY,
    runGitSync: labelGit,
  });
  return { repo, c1, roots, jobs, home: repo.home, ctxFor };
}

/** No JSON reply may carry the temp root, in either slash style. */
export function assertNoAbsPath(reply, root) {
  if (reply.json == null) return;
  const text = JSON.stringify(reply.json);
  for (const s of [root, root.replaceAll("\\", "/"), root.replaceAll("/", "\\")])
    if (text.includes(s) || text.includes(JSON.stringify(s).slice(1, -1)))
      throw new Error(`reply carries an absolute path: ${text.slice(0, 200)}`);
}
