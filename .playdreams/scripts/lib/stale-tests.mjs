// Test files that early harness versions copied into projects, beside the module they test. They are not
// installed any more, so an update changes the module and leaves the old test, which then fails or hangs.
// One that equals a released version, or the one an update put there (`installed`), is removed. The others
// are settled by update-tests.mjs.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { hashManaged } from "./managed-hash.mjs";

const DIRS = [".playdreams/scripts", ".playdreams/hooks"];
const LIST = nodePath.join(
  nodePath.dirname(fileURLToPath(import.meta.url)),
  "retired-test-hashes.json",
);

function testsIn(root, rel, out = []) {
  let entries = [];
  try {
    entries = nodeFs.readdirSync(nodePath.join(root, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name === "node_modules") continue;
    if (e.isDirectory()) testsIn(root, `${rel}/${e.name}`, out);
    else if (e.isFile() && e.name.endsWith(".test.mjs")) out.push(`${rel}/${e.name}`);
  }
  return out;
}

/** Every harness test file in a tree. */
export const harnessTests = (root) => DIRS.flatMap((d) => testsIn(root, d)).sort();

/** -> { removed, kept }: `kept` are changed tests of a module the harness ships (`isShipped`). */
export function removeStaleTests(
  root,
  { isShipped = () => false, installed = {}, dryRun = false } = {},
) {
  const released = new Set(JSON.parse(nodeFs.readFileSync(LIST, "utf8")).hashes);
  const removed = [];
  const kept = [];
  for (const rel of harnessTests(root)) {
    const p = nodePath.join(root, rel);
    const hash = hashManaged(rel, nodeFs.readFileSync(p));
    if (released.has(hash.slice(0, 16)) || installed[rel] === hash) {
      if (!dryRun) nodeFs.rmSync(p);
      removed.push(rel);
    } else if (isShipped(rel.replace(/\.test\.mjs$/, ".mjs"))) kept.push(rel);
  }
  return { removed, kept };
}
