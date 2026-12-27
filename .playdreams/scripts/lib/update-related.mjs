// Which files with the project's own changes belong to a conflict the user is asked about? Taking the new
// version of one file while a patch that works with it stays in another gives the project a mix of old and
// new rules. Two provable signs only: one module imports the other, or both use a name the project added.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { hashContent } from "../install-into.mjs";
import { importGaps, stripComments } from "./import-group.mjs";
import { questionItems } from "./update-questions.mjs";

const MODULE = /\.m?js$/;
const SIDE = ".harness-new";
// camelCase or snake_case: a plain word such as "lines" proves nothing.
const NAME = /[a-z0-9][A-Z]|[A-Za-z0-9]_[A-Za-z0-9]/;

const readText = (root, rel) => {
  try {
    return nodeFs.readFileSync(nodePath.join(root, rel), "utf8");
  } catch {
    return null;
  }
};
const namesIn = (text) =>
  (
    stripComments(text ?? "")
      .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""')
      .match(/[A-Za-z_$][\w$]*/g) ?? []
  ).filter((n) => NAME.test(n));

/** The names `ours` uses and none of `others` does. */
export function addedNames(ours, ...others) {
  const known = new Set(others.flatMap(namesIn));
  return new Set(namesIn(ours).filter((n) => !known.has(n)));
}

const moduleOf = (file, ours, ...others) => ({
  file,
  added: addedNames(ours, ...others),
  imports: new Set(importGaps(file, ours).map((g) => g.dep)),
});

/** Why `a` belongs to the conflict `b`, or null. */
function relation(a, b) {
  const short = nodePath.basename(b.file);
  if (a.imports.has(b.file)) return `it uses ${short}`;
  if (b.imports.has(a.file)) return `${short} uses it`;
  const shared = [...a.added].find((n) => b.added.has(n));
  return shared ? `the project's changes in it and in ${short} share the name ${shared}` : null;
}

/**
 * -> { items, links }: the settled files that belong to one of `conflicts` (questionItems), each with the
 * new release's version beside it in the copy `dir`, and which file goes with which conflict.
 */
export function relatedItems({ dir, stage, conflicts, managed, stock = {} }) {
  const asked = conflicts
    .filter((i) => i.kind === "both" && !i.held && MODULE.test(i.file))
    .map((i) => moduleOf(i.file, readText(dir, i.file), readText(dir, i.from), i.base));
  const links = [];
  const items = [];
  if (!asked.length) return { items, links };
  for (const [k, a] of asked.entries())
    for (const b of asked.slice(k + 1)) if (relation(a, b)) links.push([a.file, b.file]);
  const open = new Set(conflicts.map((i) => i.file));
  for (const file of managed) {
    if (!MODULE.test(file) || open.has(file)) continue;
    const ours = readText(dir, file);
    const theirs = readText(stage, file);
    if (ours === null || theirs === null) continue;
    const hash = hashContent(ours);
    if (hash === hashContent(theirs) || stock[file]?.includes(hash)) continue;
    const own = moduleOf(file, ours, theirs);
    const found = asked.map((b) => [b.file, relation(own, b)]).filter(([, why]) => why);
    if (!found.length) continue;
    links.push(...found.map(([to]) => [file, to]));
    nodeFs.copyFileSync(nodePath.join(stage, file), nodePath.join(dir, file + SIDE));
    const entry = { file, sidecar: file + SIDE, evidence: found[0][1], merged: ours };
    items.push({ ...questionItems({ dir, entries: [entry] })[0], kind: "related" });
  }
  return { items, links };
}
