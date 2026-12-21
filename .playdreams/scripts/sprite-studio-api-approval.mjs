// The approval step of the two studio routes that spend (plan contract "Paid approval"): the image
// route's POST images/generate and the picker's POST generate. Both run it BEFORE they reach
// generateImage / generateTakes, so nothing is reserved until the artist approved. The check itself
// lives in the playdreams server's host worker (playdreams-mcp/approvals.mjs), which hands it in as
// `ctx.approvals`. FAIL CLOSED: a studio mounted without it (the standalone companion-serve.mjs)
// answers 403 APPROVAL_UNAVAILABLE and cannot spend.
import { sendJson } from "./sprite-studio-api-http.mjs";

/** True when this studio can ask for approval; otherwise answers 403 and returns false. */
export function requireApprovals(res, ctx) {
  if (typeof ctx?.approvals?.gateRequest === "function") return true;
  sendJson(res, 403, {
    ok: false,
    code: "APPROVAL_UNAVAILABLE",
    error:
      "paid generation needs the studio opened through the playdreams server (studio_open); this studio cannot spend",
  });
  return false;
}

/**
 * The destructive routes (the take cancel and the engine export — the page routes behind the
 * registry's destructive art_cancel / art_export): the page key runs it as the artist's own click;
 * the link token alone answers 428 and pushes approvals' $0 confirm card (never auto-approved); an
 * approved `x-pd-approval` retry runs once; no approvals answers 403. Returns true when it may run.
 * Call requireConfirm first (before any read that could 404) so a standalone studio always refuses.
 */
export function requireConfirm(res, ctx) {
  if (typeof ctx?.approvals?.confirmRequest === "function") return true;
  sendJson(res, 403, {
    ok: false,
    code: "APPROVAL_UNAVAILABLE",
    error:
      "this action needs the artist's confirm: open the studio through the playdreams server (studio_open)",
  });
  return false;
}

export async function confirmDestructive(req, res, ctx, { name, opArgs }) {
  const gate = await ctx.approvals.confirmRequest(req.headers, { name, opArgs });
  if (gate?.status === "approved") return true;
  if (gate?.status === "needs_confirmation") {
    sendJson(res, 428, {
      ok: false,
      code: "NEEDS_CONFIRMATION",
      error: "the artist must confirm this in the studio; retry with x-pd-approval",
      ...gate,
    });
    return false;
  }
  sendJson(res, 403, {
    ok: false,
    code: gate?.code ?? "APPROVAL_UNAVAILABLE",
    error: gate?.error ?? "the confirm check gave no answer",
  });
  return false;
}

/**
 * Ask for approval of one paid operation. Returns the idempotency key to reserve under (an
 * approved requestId, else the client's own key), or null once it has answered: 428 with
 * `status: "needs_confirmation"` and the quote, or 403 for a refused retry.
 */
export async function approvedKey(req, res, ctx, { name, opArgs, quote, idempotencyKey }) {
  const gate = await ctx.approvals.gateRequest(req.headers, { name, opArgs, quote });
  if (gate?.status === "approved") return gate.requestId ?? idempotencyKey;
  if (gate?.status === "needs_confirmation") {
    sendJson(res, 428, {
      ok: false,
      code: "NEEDS_CONFIRMATION",
      error: "the artist must approve this quote in the studio; retry with x-pd-approval",
      ...gate,
    });
    return null;
  }
  sendJson(res, 403, {
    ok: false,
    code: gate?.code ?? "APPROVAL_UNAVAILABLE",
    error: gate?.error ?? "the approval check gave no answer",
  });
  return null;
}
