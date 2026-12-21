// Migration from a project's own dedicated-Jen tooling (a tools/ launcher, its session tracker and a
// settings.local.json rewake copy) to the harness feature. Preview first: it lists what it would
// remove and prints the sha256 of the file as read; --apply needs that digest back, so nothing
// changes that the owner did not see. It removes, from .claude/settings.local.json only, every
// studio-rewake registration (the harness seed registers it; a local copy, async or not, is a
// duplicate, and a synchronous one disables the waiter) and every hook that runs
// tools/jen-track-session.mjs; it keeps the file's indent and line endings. It imports a
// tools/.jen-session.json session id into the Jen history so --resume-id can recover it. It never
// edits config.json, never deletes the project's tools/ files, and never stops a running session.
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withLock } from "./studio-jen-state.mjs";

const DROP_RE = /studio-rewake\.mjs|jen-track-session\.mjs/;
const sha = (t) => createHash("sha256").update(t).digest("hex");

/** settings text → { text, removed: [{ event, command }] } with the matching hooks dropped. */
export function stripLocal(text) {
  const json = JSON.parse(text);
  const removed = [];
  const hooks = json?.hooks && typeof json.hooks === "object" ? json.hooks : {};
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = [];
    for (const g of groups) {
      const list = Array.isArray(g?.hooks) ? g.hooks : [];
      const left = list.filter((e) => {
        const drop = DROP_RE.test(String(e?.command ?? ""));
        if (drop) removed.push({ event, command: String(e.command) });
        return !drop;
      });
      if (left.length || !list.length) kept.push({ ...g, hooks: left });
    }
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  if (json?.hooks && !Object.keys(hooks).length) delete json.hooks;
  const indent = /^\{\r?\n([ \t]+)"/.exec(text)?.[1] ?? "  ";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const out = `${JSON.stringify(json, null, indent)}\n`.replace(/\n/g, () => eol);
  return { text: removed.length ? out : text, removed };
}

/** → { ok, lines, digest? }. */
export function migrate(root, { apply = false, digest = null } = {}) {
  const lines = [];
  const file = join(root, ".claude", "settings.local.json");
  let text = null;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    lines.push("settings.local.json: none, nothing to remove.");
  }
  let plan = { removed: [], text };
  if (text !== null) {
    try {
      plan = stripLocal(text);
    } catch (e) {
      return {
        ok: false,
        lines: [`settings.local.json is not valid JSON (${e.message}): nothing was changed`],
      };
    }
    for (const r of plan.removed) lines.push(`would remove ${r.event}: ${r.command}`);
    if (!plan.removed.length) lines.push("settings.local.json: no rewake or Jen tracker hooks.");
  }
  let legacy = null;
  try {
    legacy = JSON.parse(readFileSync(join(root, "tools", ".jen-session.json"), "utf8"));
  } catch {}
  const legacyId =
    typeof legacy?.sessionId === "string" ? legacy.sessionId : (legacy?.session_id ?? null);
  if (legacyId)
    lines.push(
      `would import the old Jen session ${legacyId} into the history (open --resume-id ${legacyId})`,
    );
  const d = text === null ? null : sha(text);
  if (!apply) {
    if (d) lines.push(`digest ${d}: run again with --apply --digest ${d}`);
    return { ok: true, lines, digest: d };
  }
  if (d && digest !== d)
    return {
      ok: false,
      lines: [
        "the digest does not match the file as it is now: preview again; nothing was changed",
      ],
    };
  if (plan.removed.length) {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, plan.text);
    renameSync(tmp, file);
    lines.push(`removed ${plan.removed.length} hook(s) from settings.local.json`);
  }
  if (legacyId)
    withLock(root, (s) =>
      s.history.some((h) => h.sessionId === legacyId)
        ? {}
        : {
            state: {
              ...s,
              history: [...s.history, { generation: 0, sessionId: legacyId, imported: true }],
            },
          },
    );
  lines.push(
    "done. The project's tools/ files are left in place; delete them when you no longer need them.",
  );
  return { ok: true, lines };
}
