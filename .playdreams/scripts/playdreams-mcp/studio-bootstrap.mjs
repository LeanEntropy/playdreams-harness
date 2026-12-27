// Page bootstrap codes (plan contract "Page bootstrap"). A code is single-use, valid 60 s and bound
// to the issuing host's hostLinkId. It lives only in the host worker's memory; the page trades it
// for { linkToken, pageKey } over POST /api/bootstrap. No code is ever logged or returned to a tool.
// On Windows the code first arrives in a form post (studio-tab-open.mjs): `enter` trades it for the
// page's own code, which only that answer holds.
import { randomBytes } from "node:crypto";

export const BOOTSTRAP_TTL_MS = 60_000;

// Both keys live as long as the host, so only its end signs a stranger out.
const USED =
  "This studio link was already used. If the studio is open in another tab, use that one. If it is not, another program may have signed in: close every session and terminal that runs this studio, then open it again. That signs everyone out.";
const fail = (status, code, error) => ({ ok: false, status, code, error });

/**
 * createBootstrap({ ctx, now, ttlMs }) → { issue({ openerLinkId }) → code, redeem(code) → { ok, body }
 * | failure }. `openerLinkId` is the link whose studio_open issued the code: the tab talks to it
 * (routing only, not an authority), and redeem hands it back.
 */
export function createBootstrap({ ctx, now = Date.now, ttlMs = BOOTSTRAP_TTL_MS }) {
  const codes = new Map();
  const prune = () => {
    const t = now();
    // A used or expired record is kept one more TTL so a replay reads "already used", not unknown.
    for (const [c, r] of codes) if (t > r.exp + ttlMs) codes.delete(c);
  };
  /** The record of a code that is good now, marked as used, or a failure. */
  const use = (code) => {
    const rec = typeof code === "string" ? codes.get(code) : undefined;
    if (!rec) return fail(404, "UNKNOWN_CODE", "unknown bootstrap code: open the studio again");
    if (rec.used) return fail(410, "ALREADY_USED", USED);
    if (now() > rec.exp) return fail(410, "EXPIRED", "this link expired: open the studio again");
    if (rec.hostLinkId !== ctx.hostLinkId)
      return fail(410, "WRONG_HOST", "this link belongs to another studio host");
    rec.used = true;
    rec.whenUsed?.();
    return { ok: true, rec };
  };
  const api = {
    issue({ openerLinkId } = {}) {
      prune();
      const code = randomBytes(32).toString("hex");
      const opener = typeof openerLinkId === "string" ? openerLinkId : null;
      codes.set(code, { exp: now() + ttlMs, hostLinkId: ctx.hostLinkId, opener, used: false });
      return code;
    },
    /** `then()` runs once when the code is used: its page on disk can go. */
    whenUsed(code, then) {
      const rec = codes.get(code);
      if (rec?.used) then();
      else if (rec) rec.whenUsed = then;
    },
    /** The code of a form post -> the page's own code. A bad one is kept: redeem says what is wrong. */
    enter(code) {
      const { rec } = use(code);
      return rec ? api.issue({ openerLinkId: rec.opener }) : code;
    },
    redeem(code) {
      const { rec, ...refused } = use(code);
      if (!rec) return refused;
      return {
        ok: true,
        body: {
          linkToken: ctx.token,
          pageKey: ctx.pageKey,
          generation: ctx.generation,
          hostLinkId: ctx.hostLinkId,
          openerLinkId: rec.opener,
        },
      };
    },
  };
  return api;
}
