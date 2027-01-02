// The write-root resolver (plan 2026-11-18 §9.1): the ONLY way to a write location. Every writer
// names its target checkout explicitly — `{ workdir }` (an MCP tool), `{ cwd }` (a CLI) or
// `{ editTarget }` (a Studio tab's checkout id) — and this module turns it into one validated
// checkout of the repository whose primary working tree is `home`, per request. Nothing is stored
// in module state: a resolved target is a value passed down the call. No fallback to the primary
// tree or to the server's cwd: a missing or invalid target is refused (WriteTargetError). In a
// project without git there is one root; a missing target resolves to it, a present one must be in it.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { checkoutLabel } from "./art-checkout-labels.mjs";
import { assertNoNestedCheckout, safeRepoPath } from "./art-gen-paths.mjs";
import {
  checkoutSignature,
  listCheckouts,
  matchCheckout,
  projectIdentity,
} from "./lib/art-project.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { withLock } from "./sprite-studio-lock.mjs";

/** The checkout this script file lives in: a CLI's project. */
export const SCRIPT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const EDIT_TARGET_HEADER = "x-pd-edit-target";
const CHECKOUT_ID_RE = /^w-(main|[0-9a-f]{12})$/;
const STATUS = {
  WORKDIR_REQUIRED: 400,
  WORKDIR_UNKNOWN: 400,
  WORKDIR_FOREIGN: 400,
  EDIT_TARGET_REQUIRED: 409,
  PATH_ESCAPE: 400,
  PATH_OTHER_CHECKOUT: 400,
};

/** A StoreError (so every studio route answers it) with its own HTTP status. */
export class WriteTargetError extends StoreError {
  constructor(code, message) {
    super(code, message);
    this.name = "WriteTargetError";
    this.code = code;
    this.status = STATUS[code] ?? 400;
  }
}
const refuse = (code, message) => {
  throw new WriteTargetError(code, message);
};

const fold = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
function real(fs, p) {
  try {
    return (fs.realpathSync.native ?? fs.realpathSync)(p);
  } catch {
    return null;
  }
}
const within = (base, p) => {
  const b = fold(base);
  const t = fold(p);
  return t === b || t.startsWith(b.endsWith(sep) ? b : b + sep);
};

/** The first directory in (root, abs] holding a `.git` entry, or null. */
function nestedGitDir(fs, root, abs) {
  const rel = relative(root, abs);
  if (!rel) return null;
  let cur = root;
  for (const seg of rel.split(/[\\/]/)) {
    cur = join(cur, seg);
    if (fs.existsSync(join(cur, ".git"))) return cur;
  }
  return null;
}

/** The nearest directory at or above `abs` holding a `.git` entry (classification only), or null. */
function nearestGitRoot(fs, abs) {
  let cur = abs;
  for (;;) {
    if (fs.existsSync(join(cur, ".git"))) return cur;
    const up = dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

/** True when `root/.git` is a file naming an admin dir of `commonDir` that is gone (pruned). */
function prunedOf(fs, root, commonDir) {
  try {
    const gd = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(join(root, ".git"), "utf8"))?.[1];
    return Boolean(gd) && within(join(commonDir, "worktrees"), resolve(root, gd));
  } catch {
    return false;
  }
}

function checkoutList(home, opts) {
  const { runGit, fs = nodeFs, cache } = opts;
  const signature = checkoutSignature(home, { fs });
  const hit = cache?.get(home);
  if (hit && hit.signature === signature) return hit.list;
  const list = listCheckouts(home, { ...(runGit ? { runGit } : {}), fs });
  if (list.available) cache?.set(home, { signature: list.signature, list });
  return list;
}

function labelOf(home, checkout, fs) {
  const l = checkoutLabel(home, checkout, { fsLike: fs });
  return l.label ?? (checkout.primary ? "Main project" : "Working copy");
}

function targetOf(checkout, label, checkouts, git) {
  const t = { checkoutId: checkout.id, root: checkout.root, label };
  // The checkout list rides along for the owning-checkout rule; never serialised into a result.
  Object.defineProperties(t, {
    checkouts: { value: checkouts, enumerable: false },
    git: { value: git, enumerable: false },
  });
  return t;
}

/** What the caller passed, as { kind, value } (value undefined when absent). */
function inputOf(request) {
  const r = request ?? {};
  if ("editTarget" in r) return { kind: "editTarget", value: r.editTarget };
  if ("cwd" in r) return { kind: "cwd", value: r.cwd };
  return { kind: "workdir", value: r.workdir };
}

function single(root, input, fs) {
  const t = targetOf({ id: "w-main", root }, "Main project", [{ id: "w-main", root }], false);
  const { kind, value } = input;
  if (value === undefined || value === null || value === "") return t;
  if (kind === "editTarget") {
    if (value !== "w-main") refuse("WORKDIR_UNKNOWN", "this project has one working copy: w-main");
    return t;
  }
  const abs = typeof value === "string" && isAbsolute(value) ? real(fs, value) : null;
  if (!abs || !within(real(fs, root) ?? root, abs))
    refuse("WORKDIR_UNKNOWN", `${kind} must be the project folder or a folder inside it`);
  if (nestedGitDir(fs, real(fs, root) ?? root, abs))
    refuse("WORKDIR_FOREIGN", `${kind} is inside another repository nested in the project`);
  return t;
}

/**
 * resolveWriteTarget(home, { workdir } | { cwd } | { editTarget }, { runGit, fs, cache })
 * → { checkoutId, root, label } | throws WriteTargetError. `home` may be any checkout of the
 * repository (it is normalised to the primary working tree). `cache` (a Map the caller owns) reuses
 * the checkout list while the spawn-free signature is unchanged.
 */
export function resolveWriteTarget(home, request, opts = {}) {
  const fs = opts.fs ?? nodeFs;
  const id = projectIdentity(home, { fs });
  const input = inputOf(request);
  if (!id.git) return single(resolve(id.home), input, fs);
  const { kind, value } = input;
  if (value === undefined || value === null || value === "")
    refuse(
      kind === "editTarget" ? "EDIT_TARGET_REQUIRED" : "WORKDIR_REQUIRED",
      kind === "editTarget"
        ? "choose where this tab saves (an edit target) and retry"
        : "pass workdir: the absolute path of the checkout you are working in",
    );
  const list = checkoutList(id.home, { ...opts, fs });
  if (!list.available)
    refuse("WORKDIR_UNKNOWN", `the working copies cannot be listed: ${list.error ?? "git failed"}`);
  const labels = () => list.checkouts.map((c) => labelOf(id.home, c, fs)).join("; ");
  let checkout;
  if (kind === "editTarget") {
    checkout =
      typeof value === "string" && CHECKOUT_ID_RE.test(value)
        ? list.checkouts.find((c) => c.id === value)
        : null;
    if (!checkout) refuse("WORKDIR_UNKNOWN", `no such working copy; there are: ${labels()}`);
  } else {
    if (typeof value !== "string") refuse("WORKDIR_REQUIRED", `${kind} must be a path string`);
    if (!isAbsolute(value)) refuse("WORKDIR_UNKNOWN", `${kind} must be an absolute path`);
    const abs = real(fs, resolve(value));
    if (!abs) refuse("WORKDIR_UNKNOWN", `${kind} does not exist; working copies: ${labels()}`);
    const matched = matchCheckout(list.checkouts, abs, { fs });
    checkout = list.checkouts.find((c) => c.id === matched);
    const gitRoot = checkout ? nestedGitDir(fs, checkout.root, abs) : nearestGitRoot(fs, abs);
    if (gitRoot) {
      const other = projectIdentity(gitRoot, { fs });
      if (
        !other.git
          ? !prunedOf(fs, gitRoot, id.commonDir)
          : fold(other.commonDir) !== fold(id.commonDir)
      )
        refuse("WORKDIR_FOREIGN", `${kind} belongs to another repository`);
      refuse("WORKDIR_UNKNOWN", `${kind} is not a live working copy; there are: ${labels()}`);
    }
    if (!checkout)
      refuse("WORKDIR_UNKNOWN", `${kind} is in no working copy; there are: ${labels()}`);
  }
  return targetOf(checkout, labelOf(id.home, checkout, fs), list.checkouts, true);
}

/**
 * The absolute destination for `rel` (target-relative) under `target`, after every art-gen-paths
 * rule and the owning-checkout rule; PATH_ESCAPE or PATH_OTHER_CHECKOUT otherwise.
 */
export function resolveWritePath(target, rel) {
  if (!target?.root || !target.checkoutId) refuse("WORKDIR_REQUIRED", "no resolved write target");
  const owner = target.checkouts ? { checkouts: target.checkouts, id: target.checkoutId } : null;
  try {
    return join(target.root, safeRepoPath(target.root, rel, "the path", { out: true, owner }));
  } catch (e) {
    if (e?.code === "PATH_OTHER_CHECKOUT") refuse("PATH_OTHER_CHECKOUT", e.message);
    refuse("PATH_ESCAPE", String(e?.message ?? e));
  }
}

/** PATH_OTHER_CHECKOUT unless an existing `rel` (a file being recorded) is owned by `target`. */
export function assertOwned(target, rel) {
  const owner = target.checkouts ? { checkouts: target.checkouts, id: target.checkoutId } : null;
  try {
    assertNoNestedCheckout(target.root, String(rel).replaceAll("\\", "/"), owner);
  } catch (e) {
    refuse("PATH_OTHER_CHECKOUT", e.message);
  }
}

/** `abs` as a forward-slash path relative to `target`'s root; PATH_ESCAPE when it is outside. */
export function relInside(target, abs) {
  const rel = relative(target.root, resolve(abs)).replaceAll("\\", "/");
  if (!rel || rel === ".." || rel.startsWith("../") || isAbsolute(rel))
    refuse("PATH_ESCAPE", "the path leaves the working copy it is written in");
  return rel;
}

/**
 * A harness-state file of `target` (`.playdreams/var/...`, e.g. jen's asset-sources ledger) as an
 * absolute path inside that checkout, owned by it. The one write the art-gen --out rule's
 * `.playdreams/` denial does not cover, so it is allowed only under `.playdreams/var/`.
 */
export function resolveStatePath(target, rel) {
  const r = relInside(target, resolve(target.root, String(rel)));
  if (!/^\.playdreams\/var\//.test(r))
    refuse("PATH_ESCAPE", "a state path lives under .playdreams/var/");
  assertOwned(target, r);
  return join(target.root, r);
}

/** `abs` (any absolute path) as a write destination under `target`. */
export const resolveWriteAbs = (target, abs) => resolveWritePath(target, relInside(target, abs));

/** A target for one known root with no discovery (an adapter called with a bare game root). */
export const targetForRoot = (root) =>
  targetOf({ id: "w-main", root: resolve(root) }, "Main project", null, false);

export const pathIdFor = (pathKey) =>
  `p-${createHash("sha256").update(String(pathKey)).digest("hex").slice(0, 24)}`;

/** Runs `fn` under `<home>/.playdreams/var/art/locks/<checkoutId>-<pathId>.lock`. */
export function withAssetLock(home, target, pathKey, fn, opts = {}) {
  const h = projectIdentity(home, { fs: opts.fs ?? nodeFs }).home;
  const name = `${target.checkoutId}-${pathIdFor(pathKey)}.lock`;
  return withLock(join(h, ".playdreams", "var", "art", "locks", name), fn, opts.lock);
}

/** A CLI's target: the checkout of its project (`home`, default this script's) holding `cwd`. */
export const cliTarget = ({ cwd = process.cwd(), home = SCRIPT_ROOT, ...opts } = {}) =>
  resolveWriteTarget(home, { cwd: resolve(cwd) }, opts);

/**
 * A console CLI's output path (`out` relative to `cwd`) as a checked absolute destination in the
 * cwd's checkout. `stores` lists harness store roots (the studio store a studio-spawned generator
 * writes into); a path inside one of them passes as a store write.
 */
export function cliWritePath(out, { cwd = process.cwd(), stores = [], ...opts } = {}) {
  const fs = opts.fs ?? nodeFs;
  const abs = resolve(cwd, String(out ?? ""));
  for (const s of stores) {
    const base = real(fs, s);
    if (!base) continue;
    let cur = abs;
    while (!fs.existsSync(cur) && dirname(cur) !== cur) cur = dirname(cur);
    if (within(base, real(fs, cur) ?? cur) && within(resolve(s), abs)) return abs;
  }
  return resolveWriteAbs(cliTarget({ cwd, ...opts }), abs);
}

/**
 * A Studio write route's target: the tab's X-PD-Edit-Target header resolved against the host's
 * root. `required` (a checkout-class route): a missing header is 409 EDIT_TARGET_REQUIRED (one-root
 * projects resolve it to the root); otherwise a missing header is no target (null).
 */
export function requestTarget(req, ctx, { required = false } = {}) {
  const raw = req?.headers?.[EDIT_TARGET_HEADER];
  const editTarget = typeof raw === "string" && raw ? raw : undefined;
  if (editTarget === undefined && !required) return null;
  if (!ctx?.repoRoot) refuse("WORKDIR_REQUIRED", "the studio has no project root to write into");
  ctx.checkoutCache ??= new Map();
  const opts = { cache: ctx.checkoutCache, ...(ctx.writeRootOpts ?? {}) };
  return resolveWriteTarget(ctx.repoRoot, { editTarget }, opts);
}
