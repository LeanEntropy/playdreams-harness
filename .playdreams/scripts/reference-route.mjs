#!/usr/bin/env node
// reference-route — THE route verifier. One declarative manifest, one run, one immutable
// result. There is no way to type a verdict.
//
//   node .playdreams/scripts/reference-route.mjs --route <route.json> [--json <out>]
//   node .playdreams/scripts/reference-route.mjs --template
//
// WHAT THIS REPLACES, AND WHY IT IS ONE FILE. Tier 2/3 shipped an aggregate runner and a
// separate completion record, and the seam between them was the defect: the runner executed
// verifiers, the record accepted `--record <check> --status PASS` from a human, and the
// route's most decisive checks — the comparison, player-driven behaviour, the capture, the
// content ratio — sat outside the runner or vanished as a non-blocking N/A when an optional
// argument was omitted. Under time pressure that shape produces the greenest summary
// available, which is exactly the failure the whole rework existed to remove.
//
// So: COMPLETION IS GENERATED, NEVER TYPED. A check passes because a producer ran, exited 0,
// and its evidence hashes match. The result is the record. There is no CLI that writes a
// status, and nothing downstream reads a hand-editable per-check file.
//
// NOTHING IS OPTIONAL BY OMISSION. Every manifest entry declares the inputs it needs. A
// missing input is a BLOCKING failure naming the input, never a silent N/A — because "the
// argument wasn't passed" and "the check passed" must never produce the same colour.
//
// THE ONE APPLICABILITY DISTINCTION THAT SURVIVES, because it is real: a family the engine
// does not address by index genuinely has no identity to bind, and that is recorded as a
// non-blocking N/A. Every other N/A was circular — inferring "no roles are declared" from
// the absence of the declaration itself — and is gone.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { gameDirRel, readConfig, readScopeState } from "./game-dir.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { FEATURE_VERIFY, repoRoot } from "./paths.mjs";
// The engine adapter turns config.engine into this route's skip set, its build manifest and its
// template. An unknown/absent engine is REFUSED here (stoppedAt "engine"), never defaulted.
import {
  manifestProblems,
  resolvedReferenceAdapter,
  routeTemplateFor,
  skipDirRe,
} from "./reference-engine-adapter.mjs";
// The declarative verifier MANIFEST and its constants, and the build fingerprint, live in their own
// modules (300-line cap). Imported for use here and re-exported so every importer and test of
// reference-route.mjs is unchanged.
import {
  citedClips,
  MANIFEST,
  NOT_PRINTED,
  RESULT_PATH,
  SCHEMA_VERSION,
  UNVERIFIED_CLASSES,
} from "./reference-route-manifest.mjs";
import { provenancePass, runSyntheticChecks } from "./reference-route-synthetic.mjs";
import { COMPLETION_CHECKS, routeCalibration } from "./reference-vocabulary.mjs";
import { buildFingerprint, enumerateFiles, hashFile } from "./source-fingerprint.mjs";
// The CLI's exit codes ARE this gate's verdict — 0 pass / 1 fail — taken from the one contract
// (verdict.mjs) rather than as bare literals, so the route reports refusal through the same
// vocabulary every other gate does.
import { EXIT } from "./verdict.mjs";

export {
  buildFingerprint,
  citedClips,
  enumerateFiles,
  hashFile,
  MANIFEST,
  NOT_PRINTED,
  RESULT_PATH,
  SCHEMA_VERSION,
  UNVERIFIED_CLASSES,
};

export const HARNESS_ROOT = repoRoot(import.meta.url);
const script = (name) => join(HARNESS_ROOT, ".playdreams/scripts", name);

const readJson = (p) => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

// ── discovery: schema-owned patterns, not a raw prefix ───────────────────────
// `startsWith(slot.id)` let `icon` and `icon_large` claim the same file, and let an
// unrelated PNG make a missing family look present. A slot now owns its pattern.
export function slotMatcher(slot) {
  if (slot.assetPattern) {
    const re = new RegExp(
      `^${String(slot.assetPattern)
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, "[^/]*")}$`,
      "i",
    );
    return (f) => re.test(f);
  }
  // Default: the slot id alone, or followed by a NUMERIC index. `icon` and `icon_large` are
  // structurally identical under any prefix rule, so a non-numeric suffix is treated as a
  // DIFFERENT SLOT — a slot that wants such a file declares `assetPattern` explicitly. That
  // is the point of schema-owned patterns: the ambiguity is resolved by declaration, not by
  // a rule guessing which of two slots meant it.
  const esc = slot.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${esc}(?:[-_.]\\d+)?\\.png$`, "i");
  return (f) => re.test(f);
}

export function discover(root, route, skip) {
  const slotsFile = route.slots ? join(root, route.slots) : null;
  const slots = Array.isArray(readJson(slotsFile ?? "")?.slots) ? readJson(slotsFile).slots : [];
  const assetsRoot = route.assetsRoot ? join(root, route.assetsRoot) : null;
  const files = assetsRoot
    ? enumerateFiles(root, route.assetsRoot, skip)
        .map((f) => relative(assetsRoot, f).replaceAll("\\", "/"))
        .filter((f) => f.toLowerCase().endsWith(".png"))
    : [];

  const families = slots
    .filter((s) => s?.id)
    .map((s) => {
      const match = slotMatcher(s);
      const matched = files.filter((f) => match(f.split("/").pop()));
      return {
        id: s.id,
        files: matched.length,
        matched,
        indexAddressed: s.indexAddressed === true,
      };
    });
  const claimed = new Set(families.flatMap((f) => f.matched));
  return {
    slotsFile,
    assetsRoot,
    slots: slots.length,
    families,
    withFiles: families.filter((f) => f.files > 0),
    orphanFiles: files.filter((f) => !claimed.has(f)),
    pngs: files.length,
  };
}

export function enumerationProblems(d) {
  const p = [];
  if (!d.slotsFile)
    p.push(
      "route.slots is not declared — there is nothing to enumerate, and a suite with no subjects reports success by measuring nothing",
    );
  else if (!d.slots)
    p.push(
      `${d.slotsFile} declares 0 slots — the enumeration is empty, so every property below would pass vacuously`,
    );
  if (!d.assetsRoot)
    p.push("route.assetsRoot is not declared — a family audit over nothing is not a pass");
  else if (!d.pngs) p.push(`${d.assetsRoot} contains 0 PNG files — nothing to audit`);
  if (d.slots && d.pngs && !d.withFiles.length)
    p.push(
      `${d.slots} slot(s) and ${d.pngs} PNG(s) were found, but NO file matches any declared slot's pattern — discovery is broken, not clean`,
    );
  return p;
}

/**
 * @param opts `{ capture }` — `{ key: marker }`. See below; only a row that NEEDS a specific
 *             number out of a child's output declares one.
 */
export function runOne(id, argv, root, exec, opts = {}) {
  let exit = 0;
  let out = "";
  try {
    out = exec("node", argv, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (e) {
    exit = typeof e.status === "number" ? e.status : 1;
    out = `${e.stdout ?? ""}${e.stderr ?? ""}`;
  }
  const lines = String(out ?? "")
    .trim()
    .split("\n")
    .filter(Boolean);
  const rec = {
    id,
    invocation: ["node", ...argv].join(" "),
    exit,
    status: exit === 0 ? "PASS" : "FAIL",
    outputHash: createHash("sha256")
      .update(out ?? "")
      .digest("hex")
      .slice(0, 16),
    tail: lines.slice(-3),
  };
  // A NAMED FACT, KEPT WHEREVER THE CHILD PRINTED IT. `tail` answers "what did this say last", which
  // is the right question for a failure and the wrong one for a number: the measurement CLI prints
  // its rule reach near the TOP of the verdict, and every optional closing line below it — a state
  // line, a retraction line, the findings, the closing verdict — pushes reach out of a fixed
  // three-line window. So on exactly the runs where reach carries information, the route's own
  // record did not have it. Widening the window would only relocate the boundary the next optional
  // line crosses, so the fact is NAMED instead, by a marker constant the child prints from the same
  // definition (`REACH_MARKER`) — two copies of one string is how two surfaces come to disagree.
  // A declared capture that matches nothing records NOT_PRINTED rather than dropping the key.
  const capture = opts.capture ?? {};
  if (Object.keys(capture).length) {
    rec.captured = {};
    for (const [key, marker] of Object.entries(capture)) {
      const hit = [...lines].reverse().find((l) => l.includes(marker));
      rec.captured[key] = hit ? hit.slice(hit.indexOf(marker) + marker.length).trim() : NOT_PRINTED;
    }
  }
  return rec;
}

export function runRoute(route, { root = ".", exec = execFileSync } = {}) {
  // A non-2d target is NOT refused. It is recorded, and the checks whose numbers came from
  // the 2D corpus report UNVERIFIED instead of grading a build they cannot judge.
  const calibration = routeCalibration(route.dimension);
  const problems = [];
  const checks = [];
  const notApplicable = [];
  // THE ENGINE IS RESOLVED FIRST, and an unknown/absent engine STOPS the route before any walk —
  // the skip set (which caches/build output to ignore), the fingerprint and the discovery all depend
  // on it, and defaulting to Godot would fingerprint one engine's tree with another's rules. Resolved
  // from config, never declared in the route.
  const cfg = readConfig(root);
  const state = readScopeState(root);
  let skip, adapter;
  try {
    // C1: the engine GATE must be resolved and the CONFIG engine supported — never projectEngine's
    // state fallback to the pre-seeded Godot. resolvedReferenceAdapter throws on either failure.
    adapter = resolvedReferenceAdapter({ cfg, state });
    skip = skipDirRe(adapter);
  } catch (e) {
    return {
      schemaVersion: SCHEMA_VERSION,
      ok: false,
      calibration,
      unverified: [],
      mayClaimVerified: false,
      stoppedAt: "engine",
      fingerprint: { fingerprint: null, files: 0 },
      discovery: null,
      problems: [e.message],
      checks,
      notApplicable,
    };
  }
  const abs = (v) => (v ? join(root, v) : null);
  const c = {
    measurements: abs(route.measurements),
    absenceList: abs(route.absenceList),
    slots: abs(route.slots),
    provenance: abs(route.provenance),
    docs: abs(route.docs),
    capture: abs(route.capture),
    contentRoles: abs(route.contentRoles),
    buildRoot: abs(route.buildRoot),
    pinnedFrames: abs(route.pinnedFrames),
    screen: route.screen,
    evidenceDir: route.evidenceDir,
    playerDrivenArgs: route.playerDrivenArgs,
    // THE ENGINE PROJECT, RESOLVED RATHER THAN DECLARED. It is deliberately not a `route.*` field:
    // the harness rule is that runners resolve `config.gameDir` themselves and never take it as an
    // argument, so a route file cannot point the scene-binding audit at a tree that is not the game.
    // Absent config it resolves to the repo root, which is the pre-existing repo-root layout.
    project: join(root, gameDirRel(cfg)),
    // The resolved engine — threaded so the controls-witness row can ask `producersFor(engine)`
    // whether a runner-bound witness exists for it. Validated above (resolvedReferenceAdapter).
    engine: cfg?.engine,
    controlsWitness: abs(route.controlsWitness),
  };

  // 1. The fingerprint of the tree this result is a statement about — under the engine's skip set. The
  //    manifest must be non-empty AND cover the resolved game root (terra R5); both refusals are
  //    derived from the engine + gameDir in one place, never trusted from the route.
  const roots = Array.isArray(route.buildManifest) ? route.buildManifest : [];
  problems.push(...manifestProblems(roots, { engine: cfg?.engine, gameDir: gameDirRel(cfg) }));
  const fp = buildFingerprint(root, roots, { skip });
  if (!fp.fingerprint)
    problems.push(
      `route.buildManifest matched 0 files under ${root} — an unverifiable build is not a verified one`,
    );

  // 2. Discovery, and the enumeration asserted BEFORE any property.
  const d = discover(root, route, skip);
  problems.push(...enumerationProblems(d));
  if (problems.length)
    return {
      schemaVersion: SCHEMA_VERSION,
      ok: false,
      calibration,
      unverified: [],
      mayClaimVerified: false,
      stoppedAt: "enumeration",
      fingerprint: fp,
      discovery: d,
      problems,
      checks,
      notApplicable,
    };

  // 3. Per-family audits, derived from discovery. TWO AUDIT TYPES PER FAMILY, both always
  //    enumerated — the family audit and the SMOOTHNESS audit.
  //
  //    THE SMOOTHNESS AUDIT IS THE ONE THAT CATCHES THE GHOSTED BACKDROP, and the route ran
  //    only the family audit. `art-crop-audit` engages smoothness on a separate, mutually
  //    exclusive `--smoothness` path, so omitting the flag omitted the check entirely — the
  //    reference comparison is blind to per-asset content, the family audit measures
  //    foreign-slot pixels rather than local detail, and a plate whose holes were filled with
  //    its own median colour passes both. We shipped exactly that once.
  //
  //    It runs on EVERY family and needs no per-slot declaration, because a declaration is a
  //    thing an operator forgets on the one family that needed it. A file smaller than one
  //    patch is SKIPPED by the audit itself with its reason printed, which is the honest
  //    outcome for a subject the check cannot measure — and unlike the C5 defect, a skip here
  //    is visible in this route's own per-audit record rather than vanishing from a tally.
  const planned = d.withFiles.flatMap((f) => [
    {
      id: `perAssetAudit:${f.id}`,
      argv: [script("art-crop-audit.mjs"), "--family", f.id, "--dir", d.assetsRoot],
    },
    {
      id: `smoothnessAudit:${f.id}`,
      argv: [script("art-crop-audit.mjs"), "--family", f.id, "--dir", d.assetsRoot, "--smoothness"],
    },
  ]);
  for (const f of d.families.filter((x) => !x.files))
    problems.push(
      `perAssetAudit:${f.id}: slot "${f.id}" is declared but no asset file matches its pattern — UNVERIFIED, not verified`,
    );
  if (d.orphanFiles.length)
    problems.push(
      `${d.orphanFiles.length} asset file(s) match no declared slot (${d.orphanFiles.slice(0, 4).join(", ")}) — an asset outside the enumeration is audited by nothing`,
    );

  const synthetic = [];
  const unverified = [];
  const manifestPath = route.identityManifest ? abs(route.identityManifest) : null;
  const indexAddressed = d.families.filter((f) => f.indexAddressed);
  if (manifestPath)
    planned.push({
      id: "identityManifest",
      argv: [script("art-crop-audit.mjs"), "--manifest", manifestPath],
    });
  else if (indexAddressed.length)
    problems.push(
      `identityManifest: ${indexAddressed.length} family/families declare indexAddressed and route.identityManifest is not declared — an index-addressed asset with no established identity is a confident error no pixel check detects`,
    );
  else
    notApplicable.push({
      id: "identityManifest",
      reason: "no family is index-addressed — there is no identity to bind",
      blocks: false,
    });

  if (route.roleBindings)
    planned.push({
      id: "roleBindings",
      argv: [script("art-crop-audit.mjs"), "--bindings", abs(route.roleBindings)],
    });
  else
    problems.push(
      "roleBindings: route.roleBindings is not declared — the route decides whether roles exist, never the presence of the bindings file itself",
    );

  // 4. The declared manifest. A missing input BLOCKS, naming the field.
  for (const m of MANIFEST) {
    const missing = m.needs.filter((k) => !c[k]);
    if (missing.length) {
      problems.push(
        `${m.id}: route.${missing.join(", route.")} not declared — ${m.why}. A missing input is a failure, not an N/A.`,
      );
      continue;
    }
    // CALIBRATION, per check. Running a 2D-calibrated check against a 3D build produces a
    // PASS that means nothing, which is the vacuous-pass family wearing a new hat.
    if (m.calibratedFor && !m.calibratedFor.includes(calibration.dimension)) {
      unverified.push({
        id: m.id,
        class: "cannot-judge",
        reason: `calibrated for ${m.calibratedFor.join("/")} and this route is ${calibration.dimension} — it cannot judge this build`,
        needs: m.needsToJudge,
      });
      continue;
    }
    // THE SAME SHAPE AS `calibratedFor`, one question over: not "can this check judge this KIND
    // of build" but "has anything in this route asked this check its question at all". A check
    // that would run over an empty subject set reports UNVERIFIED with what would make it
    // answerable — it never reports PASS for having been handed nothing.
    if (m.unverifiedWhen) {
      const u = m.unverifiedWhen(route, c);
      if (u) {
        // "Nothing asked this check its question" is a `cannot-judge` state by construction — the
        // subject set is empty, and no finding exists to be resolved.
        unverified.push({
          id: m.id,
          class: u.class ?? "cannot-judge",
          reason: u.reason,
          needs: u.needs,
        });
        continue;
      }
    }
    // A synthetic check is computed in this process rather than spawned, because it needs
    // something only this process holds — the capture's bytes, or this run's own outcome.
    if (m.synthetic) {
      synthetic.push(m);
      continue;
    }
    planned.push({
      id: m.id,
      argv: m.argv(route, c),
      first: m.first,
      unverifiable: m.unverifiable,
      capture: m.capture,
    });
  }

  // 5. Run. The measurement ledger runs FIRST and its failure stops the rest: everything
  //    downstream cites ids it would not have.
  planned.sort((a, b) => (b.first === true) - (a.first === true));
  for (const p of planned) {
    const r = runOne(p.id, p.argv, root, exec, { capture: p.capture });
    // A row renders ONLY the exit codes it declared, and each declared code brings its own meaning.
    // Everything else stays pass/fail — see the `measurements` row for why this is opt-in rather
    // than a global rule, and for what a shared code cost when one sentence covered two states.
    const u = r.exit !== 0 ? p.unverifiable?.[r.exit] : undefined;
    if (u) {
      r.status = "UNVERIFIED";
      checks.push(r);
      unverified.push({
        id: p.id,
        class: u.class,
        reason: `${u.reason}${r.tail.length ? ` — ${r.tail[r.tail.length - 1]}` : ""}`,
        needs: u.needs,
      });
      continue;
    }
    checks.push(r);
    if (r.status !== "PASS") {
      problems.push(
        `${p.id}: FAIL (exit ${r.exit}) — ${r.invocation}\n${r.tail.map((l) => `      ${l}`).join("\n")}`,
      );
      if (p.first) {
        problems.push(
          "measurements failed — the rest of the route was NOT run, because every downstream check cites ids this ledger would have supplied",
        );
        break;
      }
    }
  }

  // 5b. The synthetic checks — computed here rather than spawned, because each needs something only
  //     this process holds (the capture's bytes, this run's own outcome). The loop lives in its own
  //     module (300-line cap); it pushes each check onto `checks` and returns the problems to merge.
  problems.push(
    ...runSyntheticChecks({ synthetic, c, route, root, checks, unverified, calibration, fp }),
  );

  // 5c. AGENT-MEDIATED provenance overlay (Task 2.7). A provenance-sensitive row that PASSED on an
  //     engine whose capture path the runner cannot pin (Unity's editor MCP) is recorded UNVERIFIED
  //     [agent-mediated], so mayClaimVerified goes false below and the route ends done-unvalidated.
  const featureVerify = readJson(join(root, FEATURE_VERIFY));
  provenancePass({ checks, unverified, adapter, featureVerify });

  // 6. Evidence hashes. A record that names a file it cannot hash describes nothing.
  const evidence = {};
  for (const [k, v] of Object.entries(c))
    if (typeof v === "string" && v && existsSync(v) && statSync(v).isFile())
      evidence[route[k] ?? k] = hashFile(v);

  return {
    schemaVersion: SCHEMA_VERSION,
    ok: problems.length === 0,
    calibration,
    // Loud by name, so the first run on a new dimension produces evidence rather than a
    // stall: which check, why it cannot judge, and what it would need.
    unverified,
    // THE ACKNOWLEDGEMENT IS RECORDED WHERE IT TAKES EFFECT, not only where it is typed. The Stop
    // hook reads `route.acknowledgeUnvalidated` and, when it applies, ends the turn quietly — so a
    // reader of this artifact could not tell a route with nothing to acknowledge from one that
    // acknowledged something. An escape hatch whose use leaves no trace is one nobody can review.
    acknowledgeUnvalidated: route.acknowledgeUnvalidated === true,
    mayClaimVerified:
      problems.length === 0 && calibration.status === "validated" && unverified.length === 0,
    stoppedAt: null,
    fingerprint: fp,
    discovery: d,
    evidence,
    problems,
    checks,
    notApplicable,
  };
}

// ── the generated completion verdict ─────────────────────────────────────────
// Derived from the run. There is no per-check status to type, and this function is what the
// Stop hook consults.
export function completionFrom(result) {
  const by = (pred) => result.checks.filter(pred);
  const map = {
    referenceComparison: by((c) => c.id === "referenceComparison"),
    perAssetAudits: by((c) => c.id.startsWith("perAssetAudit:")),
    // Listed INDEPENDENTLY of perAssetAudits. Folding it in would let a green
    // "perAssetAudits: PASS" mean either "both audit types passed" or "the family audit
    // passed and the smoothness audit never ran", which is the ambiguity that hid the
    // ghosted backdrop.
    smoothnessAudits: by((c) => c.id.startsWith("smoothnessAudit:")),
    contentRatio: by((c) => c.id === "contentRatio"),
    artWired: by((c) => c.id === "artWired"),
    materiality: by((c) => c.id === "materiality"),
    uiFidelity: by((c) => c.id === "uiFidelity"),
    corpus: by((c) => c.id === "corpus"),
    playerDriven: by((c) => c.id === "playerDriven"),
    controlsWitness: by((c) => c.id === "controlsWitness"),
    runtimeCapture: by((c) => c.id === "runtimeCapture"),
    leakageCanary: by((c) => c.id === "leakageCanary"),
    gddProvenance: by((c) => c.id === "gddProvenance"),
    absenceList: by((c) => c.id === "absenceList"),
    extraction: by((c) => c.id === "extraction"),
  };
  const unverified = new Map((result.unverified ?? []).map((u) => [u.id, u]));
  const checks = COMPLETION_CHECKS.map((id) => {
    if (unverified.has(id)) {
      const u = unverified.get(id);
      return {
        id,
        status: "UNVERIFIED",
        invocations: 0,
        reason: u.reason,
        needs: u.needs,
        class: u.class ?? "cannot-judge",
      };
    }
    const ran = map[id] ?? [];
    return {
      id,
      status: !ran.length ? "NOT_RUN" : ran.every((r) => r.status === "PASS") ? "PASS" : "FAIL",
      invocations: ran.length,
    };
  });
  // EVERY UNVERIFIED ROW REACHES THE REPORT, NOT ONLY THE ONES THAT HAPPEN TO BE COMPLETION CHECKS.
  // `checks` is a projection onto COMPLETION_CHECKS, so a row outside that list — `measurements`,
  // `isolation`, anything added later — could make `mayClaimVerified` false and then appear in no
  // list at all. That is how the Stop hook came to block a turn with "0 could NOT judge this build:"
  // and nothing underneath: a refusal with no content, which teaches the reader that the gate is
  // broken rather than that the build is unverified. The count and the list are now the same array.
  const otherUnverified = (result.unverified ?? [])
    .filter((u) => !COMPLETION_CHECKS.includes(u.id))
    .map((u) => ({
      id: u.id,
      status: "UNVERIFIED",
      invocations: 0,
      reason: u.reason,
      needs: u.needs,
      class: u.class ?? "cannot-judge",
    }));
  // UNVERIFIED does not block an unvalidated route — refusing here would be the fence again,
  // one layer down — but it is never counted as a pass, and it forbids the verified claim.
  const problems = checks
    .filter((c) => !["PASS", "UNVERIFIED"].includes(c.status))
    .map((c) => `${c.id}: ${c.status}`);
  return {
    ok: problems.length === 0 && result.ok,
    calibration: result.calibration ?? { status: "validated", dimension: "2d" },
    mayClaimVerified: result.mayClaimVerified === true,
    checks,
    otherUnverified,
    problems,
    fingerprint: result.fingerprint?.fingerprint ?? null,
  };
}

// THE TERMINAL STATUS. "This route may continue" and "this project may be called finished"
// are different questions, and collapsing them let an unvalidated 3D route clear the `done`
// gate with its decisive checks UNVERIFIED — `mayClaimVerified` was computed and consulted
// by nothing.
//
//   done            — every required check is a fresh PASS. The build was verified.
//   done-unvalidated— the route completed everything that could be applied to it, and one or
//                     more decisive checks COULD NOT JUDGE it. Permitted, named, and it may
//                     never be presented as verified or complete.
//   blocked         — something required failed, is stale, or never ran.
export const TERMINAL_STATUSES = ["done", "done-unvalidated", "blocked"];

export function terminalStatus(verdict) {
  if (!verdict.ok) return "blocked";
  return verdict.mayClaimVerified ? "done" : "done-unvalidated";
}

/** Fail-closed read for the Stop hook: absent, stale or incomplete all mean "not done". */
export function completionVerdict(resultDoc, { fingerprint = null } = {}) {
  if (!resultDoc)
    return {
      ok: false,
      problems: [
        "no route result — run reference-route.mjs; there is no way to record one by hand",
      ],
      checks: [],
      cannotJudge: [],
      passed: 0,
      required: COMPLETION_CHECKS.length,
    };
  const c = completionFrom(resultDoc);
  const problems = [...c.problems];
  if (fingerprint && c.fingerprint !== fingerprint)
    problems.push(
      `STALE — the result was produced against build ${c.fingerprint ?? "(none)"}, the tree is now ${fingerprint}. Re-run the route.`,
    );
  if (!fingerprint)
    problems.push(
      "the build fingerprint could not be computed — an unverifiable build is not a verified one",
    );
  // ONE ARRAY, COUNTED AND LISTED. The number the hook prints and the entries it prints under it
  // are the same value, so "N could not judge this build" followed by nothing is not expressible.
  const cannotJudge = [
    ...c.checks.filter((x) => x.status === "UNVERIFIED"),
    ...(c.otherUnverified ?? []),
  ];
  const v = {
    ok: problems.length === 0,
    calibration: c.calibration,
    mayClaimVerified: c.mayClaimVerified,
    problems,
    checks: c.checks,
    cannotJudge,
    passed: c.checks.filter((x) => x.status === "PASS").length,
    unverified: cannotJudge.length,
    required: COMPLETION_CHECKS.length,
  };
  return { ...v, terminal: terminalStatus(v) };
}

// The default scaffold — the Godot repo layout the route shipped with. The whole game dir plus
// docs is the build manifest, and the assets root is DERIVED (Game/art), not a repo-root sibling.
export const TEMPLATE = routeTemplateFor({ engine: "godot", gameDir: "Game" });

// The `--template` scaffold FOR THIS PROJECT, following its OWN resolved engine + game dir. NO Godot
// bootstrap (terra #6): resolvedReferenceAdapter throws while the engine gate is pending or the config
// engine unsupported, so a fresh reference project picks its engine before it can scaffold a route.
export function templateForProject(root = ".") {
  const cfg = readConfig(root);
  resolvedReferenceAdapter({ cfg, state: readScopeState(root) });
  return routeTemplateFor({ engine: cfg.engine, gameDir: gameDirRel(cfg) });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--template")) {
    try {
      console.log(JSON.stringify(templateForProject(flag("root") ?? "."), null, 2));
      process.exit(EXIT.pass);
    } catch (err) {
      console.error(`[route] [X] ${err.message}`);
      process.exit(EXIT.fail);
    }
  }
  const root = flag("root") ?? ".";
  const routePath = flag("route") ?? join(root, ".playdreams/var/reference/route.json");
  const route = readJson(routePath);
  if (!route) {
    console.error(
      `[route] [X] no verification manifest at ${routePath}. Start one: reference-route.mjs --template > ${routePath}`,
    );
    process.exit(EXIT.fail);
  }

  const r = runRoute(route, { root });
  const out = join(root, flag("json") ?? RESULT_PATH);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(r, null, 2) + "\n");

  if (r.stoppedAt === "enumeration") {
    console.error("[route] [X] STOPPED AT DISCOVERY — nothing below was run:");
    for (const p of r.problems) console.error(`  - ${p}`);
    process.exit(EXIT.fail);
  }
  console.log(
    `[route] ${r.discovery.slots} slot(s), ${r.discovery.withFiles.length} family/families, ${r.discovery.pngs} PNG(s) · build ${r.fingerprint.fingerprint} (${r.fingerprint.files} files)`,
  );
  for (const c of r.checks)
    console.log(`  ${c.status === "PASS" ? "[V]" : "[X]"} ${c.id.padEnd(26)} exit ${c.exit}`);
  for (const n of r.notApplicable) console.log(`  [-] ${n.id.padEnd(26)} N/A — ${n.reason}`);
  for (const u of r.unverified) {
    console.log(`  [?] ${u.id.padEnd(26)} UNVERIFIED [${u.class ?? "cannot-judge"}] — ${u.reason}`);
    console.log(`      needs: ${u.needs}`);
  }
  if (r.acknowledgeUnvalidated && r.unverified.length) {
    const live = r.unverified.filter((u) => u.class === "unresolved-findings");
    console.log(
      `[route]     acknowledgeUnvalidated: TRUE in this route — ${r.unverified.length - live.length} of ${r.unverified.length} UNVERIFIED check(s) are acknowledged and will not hold the turn.`,
    );
    if (live.length)
      console.log(
        `[route]     it does NOT reach ${live.length} of them (${live.map((u) => u.id).join(", ")}): those report LIVE FINDINGS this project can fix, and an acknowledgement is not a fix.`,
      );
  }
  const captured = r.checks.filter((c) => c.captured);
  for (const c of captured)
    for (const [k, val] of Object.entries(c.captured)) console.log(`      ${c.id} ${k}: ${val}`);

  if (r.ok) {
    console.log(`[route] [V] ${r.checks.length} verifier(s), all PASS — result: ${out}`);
    if (r.calibration.status === "validated")
      console.log(
        "[route]     referenceRoute: PASS — every DECLARED check ran against THIS tree; it makes no claim about anything the manifest does not name",
      );
    else {
      console.log(
        `[route]     referenceRoute: PASS on an UNVALIDATED route (dimension=${r.calibration.dimension}) — ${r.unverified.length} check(s) could NOT judge this build and were not run.`,
      );
      console.log(`[route]     ${r.calibration.reason}`);
      console.log(
        "[route]     mayClaimVerified: FALSE — passing what could be applied is not the same as being verified.",
      );
    }
    process.exit(EXIT.pass);
  }
  console.error(`[route] [X] ${r.problems.length} problem(s):`);
  for (const p of r.problems) console.error(`  - ${p}`);
  process.exit(EXIT.fail);
}
