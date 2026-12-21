// Background warm-up of the Gallery list's memoised facts (art-gallery-list-facts.mjs) in a Studio
// host, so even the FIRST list after the host starts, or after the scan registers new clips, does no
// per-item file I/O inside the request.
//
//   startGalleryWarm(repoRoot, { everyMs, warmContext }) -> { pass(), stop() }
//     Soon after start and then every `everyMs` (unref'd) it reads the registry and scan-cache
//     signatures; when they moved it queues one background task per record not warmed yet, newest
//     first. A task runs the list's own item pipeline on that one record, so it fills exactly the
//     keys a list reads. Tasks run one per tick on the facts queue: a user request is never behind
//     more than one record's facts.
//   listWarmContext(repoRoot) -> { sig, records, warm(rec) }  the default `warmContext` seam; the
//     list context is built only when `records` is read (a moved signature), never on a quiet poll.

import * as fs from "node:fs";
import { stateFor } from "./art-gallery-api.mjs";
import { galleryContext } from "./art-gallery-categories.mjs";
import { withVideoFields } from "./art-gallery-item-media.mjs";
import { task } from "./art-gallery-list-facts.mjs";
import { queryGallery } from "./art-gallery-query.mjs";
import { listVersions } from "./art-gallery-versions.mjs";
import { registryPaths } from "./art-registry.mjs";
import { projectIdentity } from "./lib/art-project.mjs";

const WARM_EVERY_MS = 2000;
const statSig = (p) => {
  try {
    const s = fs.statSync(p);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "none";
  }
};
const newest = (a, b) =>
  (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0);

const homes = new Map(); // launch root -> home
export function listWarmContext(repoRoot) {
  if (!homes.has(repoRoot)) homes.set(repoRoot, projectIdentity(repoRoot).home);
  const home = homes.get(repoRoot);
  const paths = registryPaths(home);
  let built = null;
  const build = () => {
    if (built) return built;
    const state = stateFor(home, {});
    const vx = listVersions(state.view(), state.index);
    built = { state, ctx: galleryContext(state, { ...vx, worktreeOnly: () => [] }) };
    return built;
  };
  return {
    sig: `${statSig(paths.events)}|${statSig(paths.scanCache)}`,
    get records() {
      return [...build().state.index.records.values()];
    },
    warm: (rec) => {
      const { state, ctx } = build();
      const one = new Map([[rec.artId, rec]]);
      withVideoFields(state, queryGallery(one, ctx, { versions: "1" }).items);
    },
  };
}

export function startGalleryWarm(
  repoRoot,
  { everyMs = WARM_EVERY_MS, warmContext = listWarmContext } = {},
) {
  const warmed = new Set(); // artId + sha256: a record whose facts are already memoised
  let lastSig = null;
  let stopped = false;
  const pass = () => {
    if (stopped) return 0;
    let wc;
    let records;
    try {
      wc = warmContext(repoRoot);
      if (wc.sig === lastSig) return 0;
      records = [...wc.records].sort(newest);
    } catch {
      return 0; // no registry yet, or it is mid-write: the next tick tries again
    }
    lastSig = wc.sig;
    let queued = 0;
    for (const rec of records) {
      const id = `${rec.artId}\0${rec.file?.sha256 ?? ""}`;
      if (!rec.artId || warmed.has(id)) continue;
      queued++;
      task(`warm\0${repoRoot}\0${id}`, () => {
        if (stopped) return;
        wc.warm(rec);
        warmed.add(id);
      });
    }
    return queued;
  };
  const first = setTimeout(pass, 0);
  first.unref?.();
  const timer = setInterval(pass, everyMs);
  timer.unref?.();
  return {
    pass,
    stop: () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}
