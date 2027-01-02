// The Keys route's rename and move bodies (Keys plan 3.2-3.4). The SERVER reads and writes the value
// itself: it never travels to the browser and back. Nothing is overwritten: a rename onto a name
// the file holds is DEST_EXISTS, a move into a file that holds the key is TARGET_HAS_KEY, a case
// variant is CASE_CONFLICT. A move takes both locks in a fixed order (project, then publisher),
// checks both versions, writes the target, then deletes from the source; if that delete fails the
// answer is COPIED_NOT_REMOVED and the owner removes the source with an ordinary, version-checked
// Delete. There is no automatic retry. Errors name keys and files by role only, never a value.
import nodePath from "node:path";
import { isRegistered } from "../lib/env-catalogue.mjs";
import {
  assertIgnored,
  createNoClobber,
  fail,
  readBytes,
  replaceFile,
  tempPathFor,
  withFileLock,
} from "../lib/env-file-commit.mjs";
import { applyEdits } from "../lib/env-file-edit.mjs";
import { canonicalName } from "../lib/env-keys.mjs";
import { parseEnvText } from "../lib/env-layers.mjs";
import { checkCase, checkChanges, DELETE_NAME_RE } from "./env-settings-setup.mjs";

const FILES = ["project", "publisher"];
const ROLE = { project: ".env", publisher: "publisher file" };
const isCustom = (k) => !isRegistered(k);
const badKey = () =>
  fail(400, "BAD_KEY", "a key name is A-Z, 0-9 and _, starting with a letter or _");

// The name a key may be written under in `file`: the set rules, without a value.
function checkNewName(file, key) {
  if (key === "PUBLISHER_ENV_FILE" && file === "project")
    throw fail(400, "USE_SETUP", "link a publisher file with Publisher > Set up");
  checkChanges(file, [{ key, op: "clear" }]);
}

/** { rename: { file, from, to }, version }: a custom key or a deprecated alias, in place. */
export async function renameBody(b, { targetOf, commit, saved }) {
  const { file, from, to } = b.rename ?? {};
  if (!FILES.includes(file)) throw fail(400, "BAD_JSON", "file is project or publisher");
  if (typeof from !== "string" || !DELETE_NAME_RE.test(from)) throw badKey();
  if (typeof to !== "string" || from === to) throw badKey();
  if (canonicalName(from) === from && isRegistered(from))
    throw fail(
      400,
      "NOT_RENAMABLE",
      `${from} is a registered key: only custom and deprecated names rename`,
    );
  checkNewName(file, to);
  commit(file, targetOf(file), b.version, [{ key: from, op: "rename", to }]);
  return saved(file, [{ key: to, op: "rename", from, to }], { applied: [to] });
}

/** { move: { key, from, to }, versions }: copy into the other file, then delete from the source. */
export async function moveBody(b, { targetOf, version, fs, write, git, saved }) {
  const { key, from, to } = b.move ?? {};
  if (!FILES.includes(from) || !FILES.includes(to) || from === to)
    throw fail(400, "BAD_JSON", "a move goes between project and publisher");
  if (typeof key !== "string" || !DELETE_NAME_RE.test(key)) throw badKey();
  checkNewName(to, key);
  const paths = { project: targetOf("project"), publisher: targetOf("publisher") };
  for (const id of FILES) {
    const p = paths[id];
    assertIgnored(nodePath.dirname(p), [p, tempPathFor(p), `${p}.pd-lock`], git);
  }
  let copied = false;
  try {
    withFileLock(
      paths.project,
      () =>
        withFileLock(
          paths.publisher,
          () => {
            for (const id of FILES)
              if (b.versions?.[id] !== version(id, paths[id]))
                throw fail(409, "FILE_CHANGED", "the file changed: reload");
            const src = readBytes(paths[from], fs)?.toString("utf8") ?? null;
            const dst = readBytes(paths[to], fs)?.toString("utf8") ?? null;
            const srcVars = parseEnvText(src ?? "");
            const dstVars = parseEnvText(dst ?? "");
            if (src === null || !(key in srcVars))
              throw fail(409, "NOT_IN_FILE", `${key} is not in the ${ROLE[from]}`);
            if (key in dstVars)
              throw fail(
                409,
                "TARGET_HAS_KEY",
                `${key} is already in the ${ROLE[to]}: delete one first`,
              );
            checkCase([{ key, op: "set" }], dstVars);
            const put = applyEdits(dst ?? "", [{ key, op: "set", value: srcVars[key] }], {
              isCustom,
            });
            const opts = { ...write, tmp: tempPathFor(paths[to]) };
            if (dst === null) createNoClobber(paths[to], put.text, opts);
            else replaceFile(paths[to], put.text, opts);
            copied = true;
            const cut = applyEdits(src, [{ key, op: "delete" }], { isCustom });
            try {
              replaceFile(paths[from], cut.text, { ...write, tmp: tempPathFor(paths[from]) });
            } catch {
              throw fail(
                500,
                "COPIED_NOT_REMOVED",
                `${key} was copied to the ${ROLE[to]} but is still in the ${ROLE[from]}: delete it there`,
              );
            }
          },
          { fs },
        ),
      { fs },
    );
  } catch (e) {
    // The copy landed: record it and refresh the live env before answering the error.
    if (copied) await saved(to, [{ key, op: "copy", from, to }]);
    throw e;
  }
  return saved(to, [{ key, op: "move", from, to }], { applied: [key] });
}
