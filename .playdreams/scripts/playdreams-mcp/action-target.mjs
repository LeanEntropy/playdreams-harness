// The write target of one action call, per transport (plan 2026-11-18 §9.2–9.3). Every entry
// declares `scope: "read" | "write"`; a write entry declares `target: "checkout" | "store"` or a
// function of its validated args returning one. `entry.schema` never lists `workdir`:
//   - MCP (via "mcp"): a write entry's REQUIRED `workdir` (optional without git) is taken off the
//     args before validation and resolved to the target; a missing one is WORKDIR_REQUIRED.
//   - Page (via "ui"): the tab's X-PD-Edit-Target header arrives as meta.editTarget. A
//     checkout-class call needs it (409 EDIT_TARGET_REQUIRED); a store-class call takes it when
//     present and runs with no target otherwise.
// The resolved target reaches handlers as meta.target (and quote/resolve/validate as deps.target).
import { resolveWriteTarget, WriteTargetError } from "../art-write-root.mjs";
import { projectIdentity } from "../lib/art-project.mjs";

export const SCOPES = ["read", "write"];
export const TARGET_CLASSES = ["checkout", "store"];
export const WORKDIR = {
  type: "string",
  maxLength: 1024,
  description:
    "the absolute path of the checkout (working copy) you are working in: pass your own working directory; every write lands there and nowhere else",
};

/** "checkout" | "store" | null for an entry and its validated args. */
export const targetClass = (entry, args) =>
  typeof entry.target === "function" ? entry.target(args ?? {}) : (entry.target ?? null);

/** Whether `root` is a git checkout (MCP `workdir` is then required on every write tool). */
export const isGitRoot = (root) => Boolean(root) && projectIdentity(root).git;

const homeOf = (deps) => deps?.studio?.repoRoot ?? deps?.home ?? null;

/**
 * The resolved target, or null (a read entry, a store-class page call without a header, or no
 * mounted root to resolve against). Throws `wrap(status, code, message)` on refusal.
 */
export function callTarget(entry, args, { via, workdir, editTarget }, deps, wrap) {
  if (entry.scope !== "write") return null;
  const home = homeOf(deps);
  if (!home) return null;
  const cls = targetClass(entry, args);
  deps.checkoutCache ??= new Map();
  const opts = { cache: deps.checkoutCache, ...(deps.writeRootOpts ?? {}) };
  try {
    if (via === "mcp") return resolveWriteTarget(home, { workdir }, opts);
    if (editTarget === undefined && cls !== "checkout") return null;
    return resolveWriteTarget(home, { editTarget }, opts);
  } catch (e) {
    if (e instanceof WriteTargetError) throw wrap(e.status, e.code, e.message);
    throw e;
  }
}

/** A write result names its target by label (git projects only; one-root projects stay as today). */
export const labelled = (result, target) =>
  target?.git && result && typeof result === "object" && !Array.isArray(result)
    ? { ...result, target: target.label }
    : result;

/** Problems with the scope/target declarations of every studio_* / art_* entry. [] = holds. */
export function scopeProblems(actions) {
  const out = [];
  for (const e of actions) {
    if (!/^(studio|art)_/.test(e.name)) continue;
    if (!SCOPES.includes(e.scope)) out.push(`${e.name} declares no scope`);
    if (e.scope === "write" && typeof e.target !== "function" && !TARGET_CLASSES.includes(e.target))
      out.push(`${e.name} is a write entry with no target class`);
    if (e.scope === "read" && e.target !== undefined)
      out.push(`${e.name} is read but has a target`);
    // A write's workdir is transport (invoke takes it off); a read entry may own one (studio_open).
    if (e.scope === "write" && e.schema?.properties?.workdir)
      out.push(`${e.name} lists workdir in entry.schema`);
  }
  return out;
}
