// The studio's store, opened with one self-heal: a project whose .gitignore predates the Art Studio
// store rule (installs before v1.193.x shipped without it) made the store refuse to start, and the
// whole studio, the Keys page included, never came up. When the rule is simply ABSENT, it is added
// under the harness marker (the same line install and update write) and the store opens. A rule that
// is present but ineffective (a negation under it, a nested ignore) is not touched: that still fails.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { spriteStudioContext } from "../companion-serve.mjs";
import { IGNORE_RULE } from "../sprite-studio-paths.mjs";

const MARKER = "# PlayDreams harness"; // install-into.mjs HARNESS_GITIGNORE_MARKER, verbatim

/** Append IGNORE_RULE to <root>/.gitignore when no line names it. true = written. */
export function addStoreIgnore(root, fs = nodeFs) {
  const file = nodePath.join(root, ".gitignore");
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e?.code !== "ENOENT") return false;
  }
  if (text.split(/\r?\n/).some((l) => l.trim() === IGNORE_RULE)) return false;
  const base = text.length && !text.endsWith("\n") ? `${text}\n` : text;
  try {
    fs.writeFileSync(file, `${base}\n${MARKER}\n${IGNORE_RULE}\n`);
    return true;
  } catch {
    return false;
  }
}

/** spriteStudioContext, retried once after addStoreIgnore when the store refused as not ignored. */
export function openStudioStore({ root, storeDeps = {}, fs = nodeFs, open = spriteStudioContext }) {
  try {
    return open({ root, port: 0, storeDeps });
  } catch (e) {
    if (e?.code !== "STORE_NOT_IGNORED" || !addStoreIgnore(root, fs)) throw e;
    return open({ root, port: 0, storeDeps });
  }
}
