// Jen's writes never need the Studio (plan 2026-11-18 §9.1 "No Studio required"): while no studio
// host answers, a WRITE tool runs here, in the playdreams server process, on the same action
// registry. It mounts the store WITHOUT a session token (minting one is the host-lock holder's
// job alone), never starts, contacts or waits for a host and never takes the host lock. Its
// target is the call's own `workdir`, resolved by invoke exactly as on the host. Paid calls get the
// headless approver art-gen uses (spendGate: the rule, else a durable approval the human gives in
// the chat or on the studio card; never a self-approval);
// a destructive call has no confirm here and is refused.
import { spendGate } from "../art-gen-consent.mjs";
import { loadJenConfig } from "../jen-config.mjs";
import { spendCaps } from "../sprite-studio-budget.mjs";
import { storeRoot, studioMountRoot } from "../sprite-studio-paths.mjs";
import { initStore } from "../sprite-studio-store-core.mjs";
import { invoke } from "./action-registry.mjs";

/**
 * The in-process store deps for `root`: the store, the project root (the studio home, whichever
 * checkout the session is rooted in; a vanished one is refused, ROOT_GONE) and the jen config.
 */
export function localDeps(root, env = process.env) {
  const repoRoot = studioMountRoot(root);
  const store = storeRoot(repoRoot);
  initStore(store, { cwd: repoRoot });
  const studio = {
    root: store,
    repoRoot,
    cfg: loadJenConfig(repoRoot, env),
    runStartedAt: new Date().toISOString(),
  };
  return { studio };
}

/**
 * createLocalInvoker(root, { depsFor?, env? }) → (name, args, { chatId }) → the handler's result.
 * `depsFor(root)` replaces the store mount (tests inject a mock generator CLI through it).
 */
export function createLocalInvoker(root, { depsFor = localDeps, env = process.env } = {}) {
  let mounted = null;
  return async (name, args, meta = {}) => {
    mounted ??= { checkoutCache: new Map(), ...(await depsFor(root, env)) };
    const caps = mounted.studio?.caps ?? spendCaps(mounted.studio?.repoRoot ?? root, env);
    const deps = { ...mounted, studio: { ...mounted.studio, caps } };
    return invoke(
      name,
      args,
      { via: "mcp", chatId: meta.chatId },
      {
        deps,
        approvals: spendGate(caps),
      },
    );
  };
}
