#!/usr/bin/env node
// feature-owner — which feature owns a file. Built from every contract's `paths` plus Civi's explicit
// no-feature globs in docs/features/_unowned.json.
//
//   node .playdreams/scripts/feature-owner.mjs resolve <paths…> [--root <dir>]
//   -> { byFeature: {ID: [paths]}, shared: {path: [IDs]}, unowned: [paths], unresolved: [paths],
//        outside: [paths] }
//
// A path under the game dir that no contract and no _unowned glob matches is `unresolved` — never a
// silent "no feature". `shared` lists every path more than one feature matches (own or shared globs).
// `outside` holds paths that are not under the game dir at all (contract globs never reach them).
// Paths may be absolute or repo-relative; output keeps them repo-relative, forward slashes.
import "./lib/script-run.mjs";
import { isAbsolute, relative, resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import {
  gameDirOf,
  globToRegExp,
  listContractIds,
  readContract,
  readUnowned,
} from "./lib/feature-contract-store.mjs";
import { EXIT } from "./verdict.mjs";

/** Pure: resolve `paths` (repo-relative) against `{ features: {ID: globs[]}, unowned: globs[], gameRel }`. */
export function resolveOwners(paths, { features, unowned, gameRel = "." }) {
  const featRes = Object.entries(features).map(([id, globs]) => [id, globs.map(globToRegExp)]);
  const unownedRes = unowned.map(globToRegExp);
  const g = gameRel === "." ? "" : `${gameRel.replace(/\/+$/, "")}/`;
  const out = { byFeature: {}, shared: {}, unowned: [], unresolved: [], outside: [] };
  for (const p of paths) {
    if (g && !p.startsWith(g)) {
      out.outside.push(p);
      continue;
    }
    const inGame = p.slice(g.length);
    const ids = featRes.filter(([, res]) => res.some((re) => re.test(inGame))).map(([id]) => id);
    for (const id of ids) {
      if (!out.byFeature[id]) out.byFeature[id] = [];
      out.byFeature[id].push(p);
    }
    if (ids.length > 1) out.shared[p] = ids;
    if (ids.length) continue;
    if (unownedRes.some((re) => re.test(inGame))) out.unowned.push(p);
    else out.unresolved.push(p);
  }
  return out;
}

/** The ownership map on disk under `root`. */
export function loadOwnership(root) {
  const features = {};
  for (const id of listContractIds(root)) {
    const c = readContract(root, id);
    features[id] = [...(c?.paths?.own ?? []), ...(c?.paths?.shared ?? [])];
  }
  return { features, unowned: readUnowned(root), gameRel: gameDirOf(root).rel };
}

export function toRepoRel(root, p) {
  const abs = isAbsolute(p) ? p : resolve(root, p);
  return relative(root, abs).replaceAll("\\", "/");
}

export function resolveFiles(root, paths) {
  return resolveOwners(
    paths.map((p) => toRepoRel(root, p)),
    loadOwnership(root),
  );
}

if (isEntrypoint(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--root");
  const root = resolve(at >= 0 ? args[at + 1] : process.cwd());
  const rest = args.filter((_a, i) => !(at >= 0 && (i === at || i === at + 1)));
  if (rest[0] !== "resolve" || rest.length < 2) {
    process.stderr.write("usage: feature-owner.mjs resolve <paths…> [--root <dir>]\n");
    process.exitCode = EXIT.fail;
  } else {
    try {
      process.stdout.write(`${JSON.stringify(resolveFiles(root, rest.slice(1)), null, 2)}\n`);
    } catch (e) {
      process.stderr.write(`feature-owner: ${e.message}\n`);
      process.exitCode = EXIT.fail;
    }
  }
}
