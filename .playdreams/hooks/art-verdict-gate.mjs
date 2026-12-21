// art-verdict-gate — the turn-end UI-change art-verdict check (insight I037: UI changes shipped without
// Jen ever judging the result). Called from verify-feature-gate.mjs AFTER its lane / stage / status /
// toolchain skip and after smoke/tests/capture pass, so the prototype lane, docs-only turns,
// mid-feature states and boxes without the engine toolchain keep their existing skips untouched.
//
// SCOPE. Godot and Unity only — the WEB engine is exempt (doctrine: the web style-card is offered,
// never gated). And only a feature that has a UI BASELINE (ui-baseline.mjs, stamped by
// feature-start.mjs) whose featureId is the active feature's. Before the project's FIRST stamp (no
// `artGate.since` in the ledger) a feature without one is grandfathered; after it, a current feature
// with a missing or mismatched baseline is UNVERIFIABLE and blocks.
//
// EXACT DECISIONS: every final decision, block or pass, re-hashes every Jen-class file in full
// (trustCache:false) and refreshes the cache from it — a same-size, same-mtime edit can neither pass
// nor pin a stale block. A baseline taken over uncommitted UI (`startDirty`, or unverifiable with no
// git) is reported as a WARNING on the block reason or as the pass result's `warning`, never a block.
//
// WHEN IT BLOCKS (a feature claimed done):
//   - the Jen-class digest (ui-digest.mjs) differs from the baseline — the feature changed UI, added
//     or DELETED a UI file (the baseline keeps the list, so deleting the last one counts) — and there
//     is no `art` record for it; or the record is for another feature; or its digest differs from the
//     current one (the UI changed after Jen judged it); or its verdict is not `accepted` by Jen (a
//     rejected verdict never satisfies the gate); or it is scoped `still`/`cycle` — the gate judges the
//     composed scene, and a pass on a still or a cycle never approves the scene it is placed in;
//   - the baseline or the record was taken under another enumeration policy (UI_POLICY): the two
//     digests are not comparable, so a fresh Jen verdict under the current policy is owed — one
//     jen-verdict.mjs run clears it (a re-stamp with a clear message, never a silent permanent block).
// The comparison never touches git, so a shallow or history-less clone behaves like a full one.
//
// STATED LIMIT: ownership is by PATH CLASS (ownership.mjs). UI built only inside a dev-owned script
// (a `scripts/` file that constructs Controls in code) is not a Jen-class file and is not caught here.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { scopeSatisfies } from "../scripts/jen-verdict.mjs";
import { readUiBaseline, UI_BASELINE } from "../scripts/ui-baseline.mjs";
import { diffUiFiles, uiSnapshot } from "../scripts/ui-digest.mjs";
import { line, unverifiable } from "../scripts/verdict.mjs";

const REMEDY =
  "Dispatch Jen (or adopt /jen) to judge the latest capture (the pngPath run-capture returned) and record her verdict: " +
  "`node .playdreams/scripts/jen-verdict.mjs --verdict accepted|rejected --png <that pngPath> --feature <id>`. " +
  "Only an ACCEPTED verdict on the current UI clears this gate; the record cannot be hand-written.";

const block = (why) => ({
  decision: "block",
  reason: `Feature marked done but its UI change was not accepted by Jen (${why}). ${REMEDY}`,
});

const list = (d) => {
  const parts = [
    ...d.changed.map((p) => `~${p}`),
    ...d.added.map((p) => `+${p}`),
    ...d.removed.map((p) => `-${p}`),
  ];
  return `${parts.slice(0, 6).join(", ")}${parts.length > 6 ? ", …" : ""}`;
};

/** Pure decision for a feature WITH a baseline (web and grandfathered are decided by artGateBlock):
 * a Stop-hook block payload, or null to let the turn end. */
export function artVerdictDecision({ featureId, baseline, current, rec }) {
  const comparable = baseline.policy === current.policy;
  if (comparable && baseline.uiDigest === current.uiDigest) return null; // feature touched no UI
  const what = comparable
    ? `this feature changed Jen-class files since its start: ${list(diffUiFiles(baseline.files, current.files))}`
    : `the UI baseline was taken under policy ${baseline.policy ?? "?"}, now ${current.policy} — the digests are not comparable, so a fresh verdict is owed`;
  if (!rec || typeof rec !== "object") return block(`${what}; no art record`);
  if (rec.policy !== current.policy)
    return block(
      `the art record was taken under policy ${rec.policy ?? "none"}, now ${current.policy} — re-record the verdict`,
    );
  if (rec.featureId !== featureId)
    return block(`${what}; the art record is for feature ${rec.featureId ?? "none"}`);
  if (rec.uiDigest !== current.uiDigest)
    return block(
      `the Jen-class files changed after her ${rec.verdict ?? "?"} verdict (recorded uiDigest ${String(rec.uiDigest).slice(0, 12)}, now ${current.uiDigest.slice(0, 12)})`,
    );
  if (rec.verdict !== "accepted" || rec.reviewer !== "jen")
    return block(
      `the recorded art verdict is "${rec.verdict ?? "none"}" — a rejected verdict never satisfies the gate`,
    );
  if (!scopeSatisfies(rec.scope, "scene"))
    return block(
      `the accepted verdict is scoped "${rec.scope}" — a still or cycle pass never approves the composed scene; judge the capture with --scope scene`,
    );
  return null;
}

/** The I/O wrapper the gate calls. `recorded` is the parsed feature-verify.json (or null). */
export function artGateBlock({ cwd, state, recorded, engine }) {
  const featureId = state?.feature?.id ?? null;
  if (engine === "web") return null;
  const baseline = readUiBaseline(cwd);
  // Present but unreadable is NOT "no baseline" (verdict contract): it may not grandfather the feature.
  if (!baseline && existsSync(join(cwd, UI_BASELINE)))
    return block(line("art-verdict", unverifiable(`${UI_BASELINE} is present but unreadable`)));
  if (!baseline || baseline.featureId !== featureId) {
    const since = state?.artGate?.since;
    if (!since || !featureId) return null; // pre-rollout: grandfathered, no hashing at all
    return block(
      line(
        "art-verdict",
        unverifiable(
          `feature ${featureId} is current after the art gate's rollout (${since}) but has no matching UI baseline (${baseline ? `baseline is for ${baseline.featureId}` : "none"}) — start features with scope-state set-feature --start`,
        ),
      ),
    );
  }
  // EVERY final decision — block or pass — is made on freshly read bytes. The exact snapshot also
  // rewrites the hash cache, so a cache an mtime-preserving edit once fooled heals here instead of
  // pinning a false block forever.
  const current = uiSnapshot(cwd, { trustCache: false });
  const payload = artVerdictDecision({ featureId, baseline, current, rec: recorded?.art ?? null });
  const warning = startWarning(baseline);
  if (payload && warning) payload.reason += ` WARNING: ${warning}.`;
  return payload ?? (warning ? { warning: `art gate: ${warning}` } : null);
}

// A dirty start is REPORTED, never blocked on: the baseline may already contain UI nobody judged.
function startWarning(b) {
  if (b.startDirty === true)
    return `baseline taken over uncommitted UI changes: ${(b.dirtyFiles ?? []).slice(0, 6).join(", ")} — Jen never judged those`;
  if (b.uncommitted?.status === "unverifiable")
    return `the baseline's uncommitted-UI check was unverifiable (${b.uncommitted.reason ?? "no git"}) — it may contain unjudged UI`;
  return null;
}

/** Chain the art check after a gate result: a block stands; a pass is re-decided by the art gate. */
export function withArtGate(result, ctx) {
  if (result?.block || result?.skipReason) return result;
  const r = artGateBlock(ctx);
  if (r?.decision === "block")
    return { block: true, payload: r, featureId: ctx.state?.feature?.id ?? "" };
  return r?.warning ? { ...result, warning: r.warning } : result;
}
