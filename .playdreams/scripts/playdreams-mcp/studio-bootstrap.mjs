// Page bootstrap codes (plan contract "Page bootstrap"). A code is single-use, valid 60 s and bound
// to the issuing host's hostLinkId. It lives only in the host worker's memory; the page trades it
// for { linkToken, pageKey } over POST /api/bootstrap. No code is ever logged or returned to a tool.
import { randomBytes } from "node:crypto";

export const BOOTSTRAP_TTL_MS = 60_000;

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
  return {
    issue({ openerLinkId } = {}) {
      prune();
      const code = randomBytes(32).toString("hex");
      const opener = typeof openerLinkId === "string" ? openerLinkId : null;
      codes.set(code, { exp: now() + ttlMs, hostLinkId: ctx.hostLinkId, opener, used: false });
      return code;
    },
    redeem(code) {
      const rec = typeof code === "string" ? codes.get(code) : undefined;
      if (!rec) return fail(404, "UNKNOWN_CODE", "unknown bootstrap code: open the studio again");
      if (rec.used) return fail(410, "ALREADY_USED", "this link was already used");
      if (now() > rec.exp) return fail(410, "EXPIRED", "this link expired: open the studio again");
      if (rec.hostLinkId !== ctx.hostLinkId)
        return fail(410, "WRONG_HOST", "this link belongs to another studio host");
      rec.used = true;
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
}
