// THE WIRING, AND NOTHING ELSE. Sprite Studio is hosted BY the Companion process for the shared
// port and chrome, but it does not share the Companion's public surface. This file is the whole
// of that mounting: no domain logic, no route table, no path parsing of its own.
//
// ── THE TWO OBLIGATIONS, WHICH PULL IN OPPOSITE DIRECTIONS ────────────────────────────────
//
//   1. `handleShell` must run BEFORE the token gate. The shell's bootstrap GET is a top-level
//      navigation carrying the token in a FRAGMENT, which browsers never send, so it arrives
//      with no token header. Gate it and the app never loads.
//
//   2. Everything `handleShell` declines must still land on a GATED handler. It deliberately
//      returns false for near-misses (`/art-studio/`, `/art-studio/nope`, …) — correct in
//      that module, where a near-miss is somebody else's 404 — which means the system property
//      "everything under the private prefixes except the claimed shapes is token-gated" is
//      established HERE and nowhere else. Let a decline fall through to companion-serve's static
//      handler and the project tree answers instead, session token included.
//
// Both hold at once because of the SHAPE of this dispatcher, not because of the order alone:
// the claim is decided ONCE, up front, by `isPrivatePath`; inside the claim every branch
// `return`s; and the LAST branch is the gate. So the shell runs first (obligation 1) and there
// is no path out of the claim that reaches the static handler (obligation 2). The exemption is
// bounded by `handleShell`'s own frozen route table and asset allowlist — it is not this file's
// to widen, and it is the ONE intended exemption in the whole system.
//
// ── ONE PREDICATE, NOT A THIRD NORMALISER ─────────────────────────────────────────────────
//
// Task 26 closed after four rounds and five distinct spellings that reached the session token.
// The diagnosis: there were TWO normalisers, one to decide and one to fetch, and every place
// they disagreed was a bypass by construction. So this file adds no third one. The claim is
// `isPrivatePath` — the same predicate the tunnel router denies on — which decodes fully,
// normalises, lowercases, and FAILS CLOSED on anything it cannot decide. Inside the claim the
// handlers route off their own RAW targets exactly as they do standing alone; this file never
// decodes, resolves, lowercases or compares a path of its own.
//
// Fail-closed has a visible consequence worth stating: a target `normalizeTarget` refuses
// (a root designator, an underflowing `..`, an unparseable escape) is claimed here and answered
// by the gate rather than by `safePath`. Both refuse; only the body and the code differ. That
// is the correct direction — the alternative is to hand an ambiguous target back to a DIFFERENT
// normaliser, which is precisely the defect that took four rounds to kill.
//
// ── THE UNDER-CLAIM DIRECTION, AND THE INVARIANT IT RESTS ON ──────────────────────────────
//
// The paragraph above is the OVER-claim half. The converse is load-bearing and easy to miss: a
// raw target spelled INSIDE `/art-studio/assets/` whose NORMALISED form leaves the private
// space is deliberately NOT claimed here, and reaches companion-serve's static handler.
// `/art-studio/assets/../../x` serves `/x`. That is correct — the target names `/x`, and the
// Companion owns `/x` — and it is not an escalation, because it is byte-identical to asking for
// `/x` directly.
//
// But "byte-identical" is not an observation about these two requests. It is TASK 26'S TOTALITY
// INVARIANT, stated in companion-private-path.mjs:
//
//     for every target T this does not deny,
//       resolve(R, relOf(T)) === resolve(R, normalizeTarget(T).join("/"))   for every root R,
//
// under win32 semantics. THIS MODULE DEPENDS ON THAT INVARIANT and cannot restate it locally:
// the whole reason an unclaimed target is safe to hand onward is that the normaliser which
// DECIDED it is not private and the one which FETCHES it agree about which file it names. Weaken
// the invariant and a target can be spelled to look non-private to `isPrivatePath` while
// `resolve` walks it into the store — which reopens the asset-prefix half of the exemption
// boundary from a file that never mentions Sprite Studio. `companion-router-differential.test.mjs`
// is what keeps the invariant true; the test named for this direction in
// sprite-studio-mount.test.mjs is what keeps the DEPENDENCY visible from this end.
//
// `handleMedia` is the one handler that does not decline — it gates first and always answers —
// so it is asked only for its own prefix, using the constant it routes on, IMPORTED rather than
// spelled here so the two can never disagree.
import { handleGalleryApi } from "./art-gallery-api.mjs";
import { handleProjectAssetsApi } from "./art-studio-project-assets.mjs";
import { isPrivatePath } from "./companion-private-path.mjs";
import { loadJenConfig } from "./jen-config.mjs";
import { handleApi, safeMessage, sendJson } from "./sprite-studio-api.mjs";
import { handleImageOpsApi } from "./sprite-studio-api-image-ops.mjs";
import { handleImageApi } from "./sprite-studio-api-images.mjs";
import { handlePickerApi } from "./sprite-studio-api-picker.mjs";
import { checkRequest, ensureSessionToken } from "./sprite-studio-auth.mjs";
import { handleMedia, MEDIA_PREFIX } from "./sprite-studio-media.mjs";
import { storeRoot, studioMountRoot } from "./sprite-studio-paths.mjs";
import { handleShell, SHELL_PATHS } from "./sprite-studio-shell.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";
import { legacyTarget } from "./studio-route-alias.mjs";
import { registerViewerAssets } from "./viewer-runtime.mjs";

registerViewerAssets(); // the 3D viewer runtime's asset map + import map (served only once fetched)

/**
 * Build the mount context: create the store, mint the per-process token, resolve config.
 *
 * BOTH ROOTS ARE ABSOLUTE, and that is a security property rather than tidiness. `safeMessage`'s
 * guarantee that no rejection carries a filesystem path is weaker with a relative root, and
 * `repoRoot: "."` is the known unsafe caller shape — so the caller's root is `resolve`d here,
 * once, and every handler downstream reads an absolute one. `handleShell` refuses a relative
 * root outright (BAD_CONFIG), which makes the guarantee structural on that surface too.
 *
 * Throws when the store is not gitignored (STORE_NOT_IGNORED). The caller decides what an
 * unmountable studio means; a Companion with no studio is a working Companion.
 *
 * `mint: false` (a standalone Companion, which never holds the host lock) mounts with NO token:
 * the private space is still claimed, and every gated route refuses (an empty token never matches).
 * Only the host-lock holder mints the one session token of the shared store.
 */
export function spriteStudioContext({
  root = process.cwd(),
  port,
  env = process.env,
  storeDeps = {},
  mint = true,
} = {}) {
  // One studio per repository: a mount from any checkout serves the studio home.
  const repoRoot = studioMountRoot(root);
  const store = storeRoot(repoRoot);
  // The store's git-ignore check must run in the repo we are serving, not the process cwd — see
  // assertStoreIgnored. Thread repoRoot as the git cwd through both callers (a caller may still
  // override it, e.g. a test stubbing exec).
  const deps = { ...storeDeps, cwd: storeDeps.cwd ?? repoRoot };
  initStore(store, deps); // refuses with STORE_NOT_IGNORED if the ignore rule is missing
  return {
    root: store,
    repoRoot,
    port,
    // `deps` is forwarded here too, not only to initStore: ensureSessionToken runs the gitignore
    // gate a SECOND time, deliberately (it creates the store directory itself, so the "the secret
    // cannot be committed" property must not depend on call order). A mount that stubbed only
    // initStore would still shell out to git on this line.
    token: mint ? ensureSessionToken(store, deps) : null,
    cfg: loadJenConfig(repoRoot, env),
    runStartedAt: new Date().toISOString(),
  };
}

/** The raw request target, minus query and fragment. Handed to no comparison of this file's own. */
const rawTarget = (req) =>
  (typeof req?.url === "string" ? req.url : "").split("#")[0].split("?")[0];

/**
 * Answer one request if it belongs to Sprite Studio. Returns true when this mount owned the
 * request — served or refused it — and false when the Companion's own routing should continue.
 *
 * `false` is returned ONLY when the target is not private at all. Once it is claimed, every path
 * through this function writes a response and returns true.
 */
export async function handlePrivateRequest(req, res, ss) {
  if (!ss || !isPrivatePath(req?.url)) return false;
  try {
    if (legacyRoute(req, res)) return true;
    return await dispatch(req, res, ss);
  } catch {
    // A CRASH INSIDE THE BOUNDARY MUST NOT BECOME THE COMPANION'S 500. That handler ends the
    // response with the raw `err.message`, which is the one place in this system where an
    // unscrubbed string reaches the wire — and a TypeError's message carries a module path and an
    // internal variable name. Same posture as checkRequest's own BAD_CONFIG guard: a rejection
    // beats a crash, and the message here is a fixed static string rather than a scrubbed one.
    //
    // Not attacker-reachable today (every handler catches its own, and the ctx is server-authored),
    // but "the boundary never leaks" should not be a property of four other modules' internals.
    if (!res.headersSent)
      sendJson(res, 500, {
        ok: false,
        code: "BAD_CONFIG",
        error: "the request could not be routed",
      });
    else res.end();
    return true;
  }
}

const SHELL_PAGES = new Set(Object.values(SHELL_PATHS));

/**
 * The pre-rename `/sprite-studio` URLs (studio-route-alias.mjs). An old SHELL PAGE asked with
 * GET/HEAD is redirected to its `/art-studio` URL, query kept (the browser keeps the `#t=`
 * fragment itself), and this returns true. Every other old target — API, media, shell assets,
 * near-misses — is rewritten in place to the new prefix and dispatched as if asked that way, so
 * an old page's in-flight fetches keep working. The redirect carries nothing of the caller's but
 * its own path and query, and always points under `/art-studio`.
 */
function legacyRoute(req, res) {
  const alias = legacyTarget(req?.url);
  if (alias === null) return false;
  const method = typeof req.method === "string" ? req.method.toUpperCase() : "";
  if (SHELL_PAGES.has(alias.path) && (method === "GET" || method === "HEAD")) {
    res.writeHead(301, { Location: alias.url.split("#")[0], "Cache-Control": "no-store" });
    res.end();
    return true;
  }
  req.url = alias.url;
  return false;
}

async function dispatch(req, res, ss) {
  // THE EXEMPTION MAY NOT OVERLAP THE STORE. `handleShell` claims its entire asset prefix on the
  // RAW target, before any gate runs, and a target can be spelled to sit inside that prefix while
  // NORMALISING into the store (`/art-studio/assets/..%2f..%2f<store>/session-token`). Nothing
  // is served today — the shell's URL is a lookup key against a frozen allowlist, never a path —
  // but that makes the store's safety a property of ANOTHER module's internals rather than of the
  // exemption's boundary. Denying first makes the two provably disjoint.
  //
  // `[]` selects the STORE rule alone out of the SAME predicate the claim above used: no second
  // normaliser, and no second copy of where the store lives.
  const inStore = isPrivatePath(req?.url, []);

  // Obligation 1: the exemption, first, before any gate. Its surface is `handleShell`'s own —
  // three literal routes and one frozen asset allowlist — and it drops the TOKEN only: Host
  // stays exact and the method stays read-only, so no write verb reaches a shell or an asset.
  if (!inStore && (await handleShell(req, res, ss))) return true;

  // The gated API surfaces. Each declines by returning false without having touched `res`. The
  // picker goes FIRST: sprite-studio-api.mjs answers 404 for every path under the prefix it does
  // not own, so a router placed after it would be unreachable.
  // The project's own Gallery section (art-studio-project-assets.mjs): two exact routes, gated.
  if (await handleProjectAssetsApi(req, res, ss)) return true;
  if (await handlePickerApi(req, res, ss)) return true;
  if (await handleGalleryApi(req, res, ss)) return true;
  if (await handleApi(req, res, ss)) return true;
  // The Images page's read routes (GET images, images/<id>, images/<id>/lineage) before the image
  // API, which answers 404 for any `images` path it does not own.
  if (await handleImageOpsApi(req, res, ss)) return true;
  if (await handleImageApi(req, res, ss)) return true;

  if (rawTarget(req).startsWith(MEDIA_PREFIX)) {
    await handleMedia(req, res, ss);
    return true;
  }

  // Obligation 2: the terminus. Everything the four handlers declined — every near-miss under
  // the route prefixes, plus the store directory, which is not a route at all but a tree of
  // ordinary files the static handler would otherwise serve — is refused by the SAME gate the
  // API uses. A token holder gets the studio's own 404; nobody gets the project tree.
  const gate = checkRequest(req, { port: ss.port, token: ss.token });
  if (!gate.ok) {
    sendJson(res, gate.status, {
      ok: false,
      code: gate.code,
      error: safeMessage(gate.code, gate.error, ss),
    });
    return true;
  }
  // No path, no method and no reason echoed back: a 404 should never be a place a caller can put
  // content of its own choosing.
  sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: "no route for that request" });
  return true;
}
