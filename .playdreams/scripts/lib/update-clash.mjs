// A name clash: the new release brings a file where the project already has one of its own. When it is a
// script beside the harness's and nothing in the project names it, the project's file moves out of the
// way by itself: a.mjs becomes a.project.mjs in the same folder, so its imports keep working. In every
// other case the user decides.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { hashManaged } from "./managed-hash.mjs";

const OURS = /^\.playdreams\/(?:scripts|hooks)\/.+\.mjs$/;
const RECORDS = /^\.playdreams\/(?:install-base|var)\//;

/** The project's own files that name `file`. `files`: the paths of the project before the update. */
export function namedBy({ dir, files, file, stock }) {
  const stem = nodePath.basename(file, ".mjs");
  return [...files].filter((rel) => {
    if (rel === file || RECORDS.test(rel)) return false;
    const at = nodePath.join(dir, rel);
    if (!nodeFs.existsSync(at)) return false;
    const data = nodeFs.readFileSync(at);
    if (!data.includes(stem)) return false;
    return !stock[rel]?.includes(hashManaged(rel, data)); // the harness's own file means its own
  });
}

/** Moves the project's file inside the copy `dir`. -> its new path, or null: ask the user. */
export function moveClash({ dir, files, file, stock }) {
  const to = file.replace(/\.mjs$/, ".project.mjs");
  if (!OURS.test(file) || nodeFs.existsSync(nodePath.join(dir, to))) return null;
  if (namedBy({ dir, files, file, stock }).length) return null;
  nodeFs.copyFileSync(nodePath.join(dir, file), nodePath.join(dir, to));
  return to;
}
