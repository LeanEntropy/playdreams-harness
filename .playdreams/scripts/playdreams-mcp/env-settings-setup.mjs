// The Keys route's request checks and the publisher set-up, split out of env-settings-routes.mjs
// (which keeps the gate, the commit and the dispatch) so each stays under the line cap. Same
// contract: every error names keys, files by role and rules only, never a value or a path.
import nodePath from "node:path";
import { addDenyRule, denyRuleFor } from "../lib/claude-deny-rule.mjs";
import { KEY_NAME_RE, validateValue } from "../lib/env-catalogue.mjs";
import { assertIgnored, createNoClobber, fail, tempPathFor } from "../lib/env-file-commit.mjs";
import { canonicalName, isClientExposed, PUBLISHER_KEYS_MARKER } from "../lib/env-keys.mjs";
import { parseEnvText } from "../lib/env-layers.mjs";
import {
  canonicalCreatePath,
  checkPublisherPath,
  checkPublisherTarget,
} from "../lib/env-path-policy.mjs";

const PUBLISHER_NAME = /^\.env\.[A-Za-z0-9_-]+$/;
export const DELETE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/**
 * The provenance labels path detection emits (lib/env-path-detect*.mjs): a save of a detected path
 * audits one of these, never the path. A test keeps the list in step with the finders.
 */
export const DETECT_SOURCES = Object.freeze([
  "found in PATH",
  "winget",
  "Scoop",
  "Steam",
  "Program Files",
  "installed program",
  "/Applications",
  "~/Applications",
  "Homebrew",
  "system install",
  "~/.local/bin",
  "Flatpak",
  "snap",
  "Unity Hub default",
  "Unity Hub custom folder",
  "Blender Foundation install",
  "Chocolatey",
  "manual install",
  "Android Studio default",
  "Android Studio JBR",
  "installed JDK",
  "Godot default keystore",
  "Android debug keystore",
  "Godot default folder",
  "self-contained editor",
  "harness cache",
  "OS environment",
]);

/**
 * A set onto a name whose case variant is active in the file (Windows env names ignore case):
 * CASE_CONFLICT naming both, before anything is written.
 */
export function checkCase(changes, vars) {
  for (const c of changes) {
    if (c.op === "delete" || c.op === "disable") continue;
    // A rename checks its new name, and may fix a case variant onto its own uppercase spelling.
    const name = c.op === "rename" ? c.to : c.key;
    const twin = Object.keys(vars).find(
      (k) => k !== name && k !== c.key && k.toUpperCase() === name,
    );
    if (twin)
      throw fail(409, "CASE_CONFLICT", `${name} clashes with ${twin} in that file: delete ${twin}`);
  }
}

/** A rename names a line the file holds, onto a name it does not: NOT_IN_FILE / DEST_EXISTS. */
export function checkCollisions(changes, vars) {
  for (const c of changes) {
    if (c.op !== "rename") continue;
    if (!(c.key in vars)) throw fail(409, "NOT_IN_FILE", `${c.key} is not in that file`);
    if (c.to in vars)
      throw fail(409, "DEST_EXISTS", `${c.to} is already in that file: delete one first`);
  }
}

/** A write body's changes, checked: [{ key, op, value? }] or a thrown fail(). */
export function checkChanges(file, changes) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 50)
    throw fail(400, "BAD_JSON", "send 1 to 50 changes");
  const seen = new Set();
  return changes.map((c) => {
    const key = c?.key;
    // A delete may name a hand-written lowercase line; every other op writes uppercase only.
    const nameRe = c?.op === "delete" ? DELETE_NAME_RE : KEY_NAME_RE;
    if (typeof key !== "string" || !nameRe.test(key))
      throw fail(400, "BAD_KEY", "a key name is A-Z, 0-9 and _, starting with a letter or _");
    if (seen.has(key)) throw fail(400, "BAD_JSON", `${key} is changed twice`);
    seen.add(key);
    if (c.op === "delete" || c.op === "disable") return { key, op: c.op };
    if (c.op !== "set" && c.op !== "clear" && c.op !== "enable")
      throw fail(400, "BAD_JSON", `${key}: op is set, clear, delete, disable or enable`);
    // A bundler inlines client-prefixed names into shipped JavaScript: never written, any file.
    if (isClientExposed(key))
      throw fail(400, "CLIENT_EXPOSED", `${key} would ship in client JavaScript: delete it`);
    if (canonicalName(key) !== key)
      throw fail(400, "DEPRECATED_NAME", `${key} is a deprecated name: use ${canonicalName(key)}`);
    if (key === PUBLISHER_KEYS_MARKER)
      throw fail(400, "KEY_NOT_ALLOWED", `${key} is an internal marker`);
    if (file === "publisher" && key === "PUBLISHER_ENV_FILE")
      throw fail(400, "KEY_NOT_ALLOWED", `${key} cannot live in the publisher file`);
    if (file === "project" && key === "PUBLISHER_ENV_FILE" && c.op === "set")
      throw fail(400, "USE_SETUP", "link a publisher file with Publisher > Set up");
    if (c.op === "enable") return { key, op: "enable" };
    if (c.op === "set") {
      const bad = validateValue(key, c.value);
      if (bad) throw fail(400, bad.code, bad.message);
      if (c.source === undefined) return { key, op: "set", value: c.value };
      // A detected path: its provenance label rides into the audit row, the path never does.
      if (c.source !== "detected" || !DETECT_SOURCES.includes(c.label))
        throw fail(400, "BAD_JSON", `${key}: source is "detected" with a known label`);
      return { key, op: "set", value: c.value, source: "detected", label: c.label };
    }
    return { key, op: "clear" };
  });
}

/**
 * The publisher set-up body. deps: { fs, pathCtx, write, git (assertIgnored's opts), describe,
 * commit(id, target, expect, changes), saved(file, rows, extra) }.
 */
export async function setupPublisher(b, deps) {
  const { fs, pathCtx, write, git, describe, commit, saved } = deps;
  const raw = b.setupPublisher?.path;
  if (typeof raw !== "string" || !raw.trim() || raw.length > 1024)
    throw fail(400, "BAD_PATH", "type the publisher file's absolute path");
  const lexical = checkPublisherPath(raw, pathCtx);
  if (!lexical.ok)
    throw fail(400, "PUBLISHER_PATH_REJECTED", "that place is not allowed: see _env-config.md");
  const typed = nodePath.resolve(lexical.path);
  if (
    !PUBLISHER_NAME.test(nodePath.basename(typed)) ||
    /\.(example|sample|template|dist)$/i.test(typed)
  )
    throw fail(400, "BAD_PATH", "name the file .env.publisher or .env.<name>");
  // Canonical first: the existing parent's realpath decides where the file lands, and that place
  // is checked against the forbidden roots BEFORE anything is created (a linked parent cannot
  // route a create into home or an OS folder).
  const canon = canonicalCreatePath(typed, { ...pathCtx, fs });
  if (!canon.ok)
    throw canon.code === "PUBLISHER_UNVERIFIABLE"
      ? fail(400, canon.code, "that folder could not be resolved: create it first")
      : fail(409, canon.code, "that place is not allowed: see _env-config.md");
  const dest = canon.path;
  let created = false;
  if (!fs.existsSync(dest)) {
    assertIgnored(nodePath.dirname(dest), [dest, tempPathFor(dest)], git);
    createNoClobber(dest, "# PlayDreams publisher file (created on the Studio Keys page)\n", write);
    created = true;
  }
  const t = checkPublisherTarget(dest, { ...pathCtx, fs });
  if (!t.ok) {
    if (created)
      try {
        fs.rmSync(dest, { force: true });
      } catch {}
    throw fail(409, t.code, "that file cannot be the publisher file");
  }
  const vars = parseEnvText(fs.readFileSync(t.path, "utf8"));
  if ("PUBLISHER_ENV_FILE" in vars || Object.keys(vars).some(isClientExposed))
    throw fail(409, "PUBLISHER_INVALID", "that file declares keys a publisher file cannot hold");
  const d = describe();
  const change = [{ key: "PUBLISHER_ENV_FILE", op: "set", value: t.path }];
  try {
    commit("project", d.paths.project, b.versions?.project, change);
  } catch (e) {
    if (!created) throw e;
    throw fail(e.status ?? 500, "CREATED_NOT_LINKED", "created but not linked: Link it");
  }
  // Claude Code's own deny rule for the linked file (Keys plan G7); a failure never undoes the link.
  const deny = addDenyRule(nodePath.dirname(d.paths.project), denyRuleFor(t.path), fs);
  return saved("project", change, { applied: ["PUBLISHER_ENV_FILE"], created, readDeny: deny.ok });
}
