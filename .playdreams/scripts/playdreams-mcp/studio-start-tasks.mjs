// The host's start chores (studio-app.mjs), each best-effort: a failure never stops the host.
//   sweep  drop day-old studio screenshots and any Chrome profile a dead capture left
//   refs   `art-studio.mjs refs migrate` once (plan 2026-11-20 §6.9): an older project's local
//          reference bytes are copied into the committed refs/, within `budgetMs`; an unfinished
//          run is marked incomplete and the next start carries on (the migration is idempotent)
import { migrateRefs } from "../art-refs.mjs";
import { sweepStudioCaptures } from "./capture-store.mjs";

export const REFS_BUDGET_MS = 1500;

/** hostStartTasks(root, { repoRoot, now, budgetMs, refs }) → { sweep, refs } (each null on failure). */
export function hostStartTasks(
  root,
  { repoRoot = root, now = Date.now, budgetMs = REFS_BUDGET_MS, refs = true, deps = {} } = {},
) {
  const out = { sweep: null, refs: null };
  try {
    out.sweep = (deps.sweep ?? sweepStudioCaptures)(root, { now: now() });
  } catch {}
  if (!refs || !repoRoot) return out;
  try {
    out.refs = (deps.migrate ?? migrateRefs)(repoRoot, { deadline: now() + budgetMs, now });
  } catch {}
  return out;
}
