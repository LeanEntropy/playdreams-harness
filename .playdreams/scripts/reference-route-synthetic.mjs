// reference-route-synthetic — the route's step-5b synthetic checks, split out of reference-route.mjs
// (300-line cap). A synthetic check is COMPUTED in-process rather than spawned, because each needs
// something only this run holds: the capture's bytes, or this run's own outcome. runRoute calls
// `runSyntheticChecks`, which pushes each check onto `checks` and RETURNS the problem strings for it
// to merge — the same shape the inlined loop produced.
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FEATURE_VERIFY } from "./paths.mjs";
import { lint as readinessLint } from "./readiness-claims.mjs";
import { MANIFEST } from "./reference-route-manifest.mjs";
import { hashFile } from "./source-fingerprint.mjs";

// The verifier rows whose PASS rests on a capture the ENGINE's runner did not pin (Task 2.7). Read off
// the manifest so the set is declared once, on the rows themselves, not restated here.
const PROVENANCE_SENSITIVE = new Set(
  MANIFEST.filter((m) => m.provenanceSensitive).map((m) => m.id),
);

// AGENT-MEDIATED PROVENANCE OVERLAY. When the resolved engine's capture path is agent-mediated (Unity:
// the editor MCP takes the shot and `unity-verify-record.mjs` stamps `provenance.mediated: "agent"` —
// no runner pins its resolution, timing or the revision it depicts), a provenance-sensitive row that
// PASSED did judge real pixels, but that PASS cannot be machine-verified. So each such PASS is overlaid
// with an `agent-mediated` UNVERIFIED entry: `mayClaimVerified` goes false and the route ends
// done-unvalidated — never a pass, never a FAIL. Acknowledgeable (permanent for the engine), exactly
// like a cannot-judge. On a runner-owned engine (Godot/Web) nothing here fires.
export function provenancePass({ checks, unverified, adapter, featureVerify } = {}) {
  const mediated =
    adapter?.captureProvenance === "agent-mediated" ||
    featureVerify?.capture?.provenance?.mediated === "agent";
  if (!mediated) return;
  const seen = new Set((unverified ?? []).map((u) => u.id));
  for (const c of checks ?? []) {
    if (c.status !== "PASS" || !PROVENANCE_SENSITIVE.has(c.id) || seen.has(c.id)) continue;
    unverified.push({
      id: c.id,
      class: "agent-mediated",
      reason: `${c.id} passed on pixels captured through the ${adapter?.engine ?? "engine"}'s agent-mediated path — no runner pinned the resolution, timing or the revision the capture depicts, so the PASS cannot be machine-verified`,
      needs:
        "a runner-owned capture path for this engine (one that pins resolution, wall-clock timing and the source revision); until then an agent-mediated route may finish done-unvalidated but never verified",
    });
  }
}

const readJson = (p) => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

// The full sha256 of a file (matches feature-verify-record's stampProvenance pngSha256), or null.
const fullSha256 = (p) => {
  try {
    return statSync(p).isFile() ? createHash("sha256").update(readFileSync(p)).digest("hex") : null;
  } catch {
    return null;
  }
};

export function runSyntheticChecks({
  synthetic,
  c,
  route,
  root,
  checks,
  unverified,
  calibration,
  fp,
}) {
  const problems = [];
  for (const m of synthetic) {
    if (m.synthetic === "capture") {
      // The capture is EVIDENCE, and it is BOUND TO THIS RUN (Task 1.7): when the runner stamped
      // provenance into feature-verify.json, the declared capture must still be the SAME bytes it
      // recorded (pngSha256) and depict THIS build (revision === this run's fingerprint). A record
      // with no provenance keeps the present-only pass.
      const h = hashFile(c.capture);
      const prov = readJson(join(root, FEATURE_VERIFY))?.capture?.provenance ?? null;
      const bond = [];
      if (!h) bond.push(`capture not found: ${c.capture}`);
      else if (prov) {
        const sha = fullSha256(c.capture);
        if (prov.pngSha256 && sha && prov.pngSha256 !== sha)
          bond.push(
            `the declared capture's bytes (${sha.slice(0, 12)}) do not match the recorded pngSha256 (${String(prov.pngSha256).slice(0, 12)}) — the capture was swapped after it was recorded`,
          );
        if (prov.revision && prov.revision !== fp.fingerprint)
          bond.push(
            `the capture depicts revision ${prov.revision}, this run's build is ${fp.fingerprint} — re-run the capture against the current tree`,
          );
      }
      const ok = !!h && bond.length === 0;
      checks.push({
        id: m.id,
        invocation: `hash ${route.capture}`,
        exit: ok ? 0 : 1,
        status: ok ? "PASS" : "FAIL",
        outputHash: h ?? "missing",
        tail: ok ? [`capture present @ ${h}, bound to ${fp.fingerprint}`] : bond,
      });
      if (!ok) problems.push(`runtimeCapture: ${bond.join("; ")} — ${m.why}`);
      continue;
    }
    if (m.synthetic === "readiness") {
      // BIND THE COMPARISON RECORD TO THIS RUN, BY HASH, before judging it. `reference-compare`
      // writes results/reference-comparison.json and cannot know which run invoked it, so on
      // its own the file cannot distinguish a current PASS from a leftover one — which is
      // exactly how a stale PASS satisfied final mode. The route knows, so the route stamps it.
      const cmp = checks.find((x) => x.id === "referenceComparison");
      if (cmp?.status === "PASS") {
        const cp = join(root, "results", "reference-comparison.json");
        const doc = readJson(cp);
        if (doc?.referenceComparison) {
          doc.referenceComparison.buildFingerprint = fp.fingerprint;
          doc.referenceComparison.boundTo = {
            capture: hashFile(c.capture),
            frames: hashFile(c.pinnedFrames),
          };
          try {
            writeFileSync(cp, `${JSON.stringify(doc, null, 2)}\n`);
          } catch {
            /* the lint below will report it as unbound */
          }
        }
      }
      // Fed THIS run's calibration and comparison outcome, so an unvalidated route is
      // satisfied by its own UNVERIFIED record and never by a leftover PASS.
      const partial = { checks, unverified, calibration, fingerprint: fp };
      let r;
      try {
        r = readinessLint(root, { final: true, routeResult: partial });
      } catch (e) {
        r = { ok: false, problems: [`readiness lint threw: ${e.message}`] };
      }
      checks.push({
        id: m.id,
        invocation: `readiness-claims (in-process, final, calibration=${calibration.status})`,
        exit: r.ok ? 0 : 1,
        status: r.ok ? "PASS" : "FAIL",
        outputHash: createHash("sha256")
          .update(JSON.stringify(r.problems ?? []))
          .digest("hex")
          .slice(0, 16),
        tail: (r.problems ?? []).slice(0, 3),
      });
      if (!r.ok) problems.push(...(r.problems ?? []).map((p) => `readinessClaims: ${p}`));
    }
  }
  return problems;
}
