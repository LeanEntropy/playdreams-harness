// lock-merge — the package-lock (v2/v3 `packages` map) surgery the mcp-external migration's
// legacy-deps bridge needs. Until a project finishes its migration, mcp-servers/package.json keeps
// the external packages at the versions the project had, so `npm ci` there still installs the old
// launch paths. `npm ci` refuses a lock that disagrees with package.json, so the bridge re-adds, from
// the project's OLD lock, exactly the entries reachable from those packages. Pure functions.

const DEP_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies"];

/** The lock key a dependency `name` of the package at `fromKey` resolves to (node resolution). */
export function resolveLockDep(packages, fromKey, name) {
  let base = fromKey;
  for (;;) {
    const k = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
    if (packages[k]) return k;
    if (!base) return null;
    const at = base.lastIndexOf("/node_modules/");
    base = at < 0 ? "" : base.slice(0, at);
  }
}

/** Every lock key reachable from the top-level packages `pkgs` (their own keys included). */
export function reachableKeys(packages, pkgs) {
  const seen = new Set();
  const queue = pkgs.map((p) => `node_modules/${p}`).filter((k) => packages[k]);
  while (queue.length) {
    const k = queue.shift();
    if (seen.has(k)) continue;
    seen.add(k);
    const e = packages[k] ?? {};
    for (const f of DEP_FIELDS)
      for (const name of Object.keys(e[f] ?? {})) {
        const dep = resolveLockDep(packages, k, name);
        if (dep && !seen.has(dep)) queue.push(dep);
      }
  }
  return seen;
}

/**
 * The shipped lock with `specs` ({pkg: spec}) added to its root entry and every old-lock entry
 * reachable from those packages added where the shipped lock has no entry. An entry the shipped
 * lock already has at a DIFFERENT version is kept as shipped and reported in `conflicts`.
 * Returns { lock, added: [keys], conflicts: [{key, old, shipped}] }.
 */
export function bridgeLock(shippedLock, oldLock, specs) {
  const lock = structuredClone(shippedLock ?? {});
  lock.packages ??= {};
  lock.packages[""] ??= {};
  lock.packages[""].dependencies = { ...(lock.packages[""].dependencies ?? {}), ...specs };
  const old = oldLock?.packages ?? {};
  const added = [];
  const conflicts = [];
  for (const k of reachableKeys(old, Object.keys(specs))) {
    const have = lock.packages[k];
    if (!have) {
      lock.packages[k] = old[k];
      added.push(k);
    } else if (have.version !== old[k].version)
      conflicts.push({ key: k, old: old[k].version ?? null, shipped: have.version ?? null });
  }
  return { lock, added, conflicts };
}

/**
 * Undo the bridge for `drop` (packages): remove them from the root entry and every key the bridge
 * added that no package in `keep` still reaches. Returns { lock, removed: [keys] }.
 */
export function unbridgeLock(lockIn, added, drop, keep = []) {
  const lock = structuredClone(lockIn ?? {});
  const pk = lock.packages ?? {};
  const rootDeps = pk[""]?.dependencies;
  if (rootDeps) for (const p of drop) delete rootDeps[p];
  const still = reachableKeys(pk, keep);
  const removed = [];
  for (const k of added ?? [])
    if (pk[k] && !still.has(k)) {
      delete pk[k];
      removed.push(k);
    }
  return { lock, removed };
}
