// The studio host's paid approvals: the durable spend record (spend-approvals.mjs) is the SOLE
// authority; the in-memory approvals (approvals.mjs) keep only the artist's own click (page key),
// the per-link auto-approve cap and destructive confirms.
//   - check: page key → inner; a link cap that covers the job → inner (auto), serialized with the
//     job's pinned quote so two calls cannot both spend one remainder; everything else is
//     art-gen-consent durableCheck — the same check the headless paths run — and an ask pushes the
//     card for the durable record. A retry resolves against the record only: a record that is gone
//     or malformed refuses, never falls back to memory;
//   - reask: reserve() asked under its lock → a durable record for this request (the same id flows);
//   - decide (the page-key card route): a durable id is decided by studioDecider (the presented
//     page key re-checked); if the chat already did, 409 ALREADY_DECIDED. Any other id is a
//     destructive confirm, decided by inner; a paid id with no record refuses;
//   - pending: inner's destructive cards plus every durable pending record (headless asks and those
//     from before a restart included); every listed id is tracked, and tick (1 s) pushes a card
//     when a record appears, is decided, expires, or disappears (state "gone").
import { durableCheck, reaskDurable } from "../art-gen-consent.mjs";
import {
  getSpendApproval,
  pendingSpendApprovals,
  SPEND_ID_RE,
  spendStatus,
  studioDecider,
} from "../spend-approvals.mjs";
import { spendCaps } from "../spend-limits.mjs";
import { createApprovals, operationArgs } from "./approvals.mjs";

/** The host worker's own approvals: the page-key cards (approvals.mjs) over the durable record. */
export const studioApprovals = ({ ctx, hub, now, store, tainted }) => {
  const broadcast = (event, data) => hub.broadcast(event, data);
  return withDurableSpend(
    createApprovals({ pageKey: () => ctx.pageKey, broadcast, now, tainted }),
    {
      store,
      broadcast,
      hostKey: () => ctx.pageKey,
      login: () => ctx.login,
    },
  );
};

/** A durable record as an approval card (studio-approval.js renders kind "paid"). */
export const spendCard = (r, state = spendStatus(r)) => ({
  requestId: r.id,
  name: r.name,
  kind: "paid",
  state: state === "used" ? "approved" : state,
  quote: r.quote,
  expiresAt: r.expiresAt,
  ...(r.planDigest ? { planDigest: r.planDigest } : {}),
});

/** withDurableSpend(inner, { store, broadcast, hostKey(), login(), env }) → the createApprovals seam. */
export function withDurableSpend(
  inner,
  { store, broadcast = () => {}, hostKey = () => null, login = () => null, env = process.env },
) {
  const push = (r) => {
    try {
      broadcast("approval", spendCard(r));
    } catch {
      /* a card push never fails the call */
    }
  };
  const capsOf = (deps) => deps?.studio?.caps ?? spendCaps(deps?.studio?.repoRoot, env);
  const seen = new Map();
  const decideCard = studioDecider(store, hostKey);
  // The link cap's auto path, one call at a time on the job's pinned quote: inner debits the cap
  // only when it still covers the job; otherwise the call goes to the durable record.
  let capChain = Promise.resolve();
  const viaCap = (o, q) => {
    const run = capChain.then(async () => {
      const cap = inner.getCap(o.meta.linkId);
      if (!(cap.usd > 0 && cap.spentUsd + q.usd <= cap.usd)) return null;
      const r = await inner.check({ ...o, entry: { ...o.entry, quote: async () => q } });
      return r?.status === "approved" ? r : null;
    });
    capChain = run.catch(() => {});
    return run;
  };
  const asked = (r) => {
    seen.set(r.id, r.state);
    push(r);
  };
  return {
    ...inner,
    async check(o) {
      const { meta = {}, deps } = o;
      if (meta.pageKey) return inner.check(o);
      // A peer-tainted link's cap reads as 0 (approvals.mjs getCap): the durable record asks.
      if (!meta.approvalRequest && meta.linkId) {
        const q = await o.entry.quote(operationArgs(o.name, o.args, o.entry?.schema), deps);
        const auto = Number.isFinite(q?.usd) ? await viaCap(o, q) : null;
        if (auto) return auto;
      }
      return durableCheck(o, capsOf(deps), { onAsk: asked, unpriced: "ask" });
    },
    reask: (o) => reaskDurable(o, { onAsk: asked }),
    decide(id, body, presentedKey) {
      const r = SPEND_ID_RE.test(id ?? "") ? getSpendApproval(store, id) : null;
      if (!r) {
        if (inner.pending().some((c) => c.requestId === id && c.kind === "paid"))
          throw Object.assign(new Error(`no spend approval ${id}: ask again`), {
            status: 404,
            code: "UNKNOWN_APPROVAL",
          });
        return inner.decide(id, body);
      }
      const d = decideCard(id, body?.decision, { pageKey: presentedKey, login: login() });
      push(d);
      return { ok: true, requestId: id, state: spendCard(d).state };
    },
    pending: () => {
      const records = pendingSpendApprovals(store);
      for (const r of records) seen.set(r.id, r.state);
      return [
        ...inner.pending().filter((c) => c.kind !== "paid"),
        ...records.map((r) => spendCard(r)),
      ];
    },
    tick() {
      let records;
      try {
        records = pendingSpendApprovals(store);
        for (const id of seen.keys())
          if (!records.some((r) => r.id === id)) {
            const r = getSpendApproval(store, id);
            if (r) push(r);
            else broadcast("approval", { requestId: id, kind: "paid", state: "gone" });
            seen.delete(id);
          }
      } catch {
        return; // a corrupt store refuses every retry; the ticker just stays quiet
      }
      for (const r of records)
        if (!seen.has(r.id)) {
          seen.set(r.id, r.state);
          push(r);
        }
    },
  };
}
