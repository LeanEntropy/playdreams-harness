// Accepted selection vs recommendation vs attestation: what runs is only ever the accepted model;
// migration seeds it once; `acceptModel` is the only writer after that; the floor uses the attested
// tier (no author -> opus); a project can never silently raise a tier or lower a cost class.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  acceptModel,
  attestationFor,
  costClassOfPrice,
  currentSelection,
  ensureSelection,
  familyTierOf,
  migrationSeed,
  parseVersion,
  resolveReviewer,
  SELECTION_FILE,
  sanitizeModelsPolicy,
  sanitizeSelection,
  versionBelow,
} from "./codex-models.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const NOW = Date.parse("2026-11-06T12:00:00Z");
const put = (root, rel, data) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
};
const att = (tier, at = "2026-08-13", costClass = "standard") => ({
  tier,
  costClass,
  attestedBy: "owner",
  basis: "owner instruction",
  at,
});
const POLICY_DOC = {
  models: {
    codex: {
      recommended: { "reviewer-strong": "m-strong" },
      priorDefault: "m-strong",
      families: { strong: { tier: "opus" }, peer: { tier: "fable" }, mid: { tier: "sonnet" } },
      costCeiling: "standard",
    },
  },
};
const POLICY = sanitizeModelsPolicy(POLICY_DOC);
const fresh = (...slugs) => ({
  state: "fresh",
  models: slugs.map((slug) => ({ slug, reasoningLevels: ["low", "medium", "high"] })),
});
const sel = (model, extra = {}) => ({
  accepted: { "reviewer-strong": { model, from: "user" } },
  attestations: {},
  ...extra,
});
const resolve = (o) =>
  resolveReviewer({ policy: POLICY, catalog: fresh("m-strong", "m-peer", "m-mid"), ...o });

test("sanitize drops unknown roles, bad ids and fields, and no longer reads legacy attestations", () => {
  const p = sanitizeModelsPolicy({
    models: {
      codex: {
        recommended: {
          "reviewer-strong": "ok-1",
          "reviewer-vibes": "ok-2",
          "reviewer-standard": "Bad Id",
        },
        attestations: { "ok-1": att("haiku") },
        surprise: true,
      },
    },
  });
  assert.deepEqual(p.recommended, { "reviewer-strong": "ok-1" });
  assert.equal(p.attestations, undefined, "legacy attestations are for older clients only");
  assert.equal(attestationFor("ok-1", p).tier, "sonnet", "the family rule, not the legacy row");
  assert.equal(p.surprise, undefined);
});

test("a changed recommendation never changes what runs", () => {
  const remote = sanitizeModelsPolicy({
    models: { codex: { ...POLICY_DOC.models.codex, recommended: { "reviewer-strong": "m-peer" } } },
  });
  const r = resolveReviewer({
    policy: remote,
    selection: sel("m-strong"),
    catalog: fresh("m-strong", "m-peer"),
  });
  assert.equal(r.ok, true);
  assert.equal(r.model, "m-strong");
});

test("migration seeds from the last logged run, else the old default; recorded from: migration", () => {
  const a = makeTempDir("codex-models-");
  assert.equal(migrationSeed(a, POLICY)["reviewer-strong"].model, "m-strong");
  put(
    a,
    ".playdreams/var/tracking/model-runs.jsonl",
    `${JSON.stringify({ role: "external-reviewer", model: "m-peer" })}\n${JSON.stringify({ role: "implementer", model: "opus" })}\n`,
  );
  assert.equal(currentSelection(a, POLICY).pending, true);
  assert.ok(!existsSync(join(a, SELECTION_FILE)), "reading never writes");
  const { selection, migrated } = ensureSelection(a, POLICY, { now: NOW });
  assert.equal(migrated, true);
  assert.deepEqual(selection.accepted["reviewer-strong"], {
    model: "m-peer",
    acceptedAt: new Date(NOW).toISOString(),
    from: "migration",
  });
  assert.equal(ensureSelection(a, POLICY).migrated, false, "seeded once");
});

test("acceptModel is the only path that changes the selection (from: user)", () => {
  const root = makeTempDir("codex-models-");
  ensureSelection(root, POLICY, { now: NOW });
  const before = readFileSync(join(root, SELECTION_FILE), "utf8");
  ensureSelection(root, POLICY, { now: NOW + 1000 });
  currentSelection(root, POLICY);
  assert.equal(readFileSync(join(root, SELECTION_FILE), "utf8"), before);
  const r = acceptModel(root, "reviewer-strong", "m-peer", { now: NOW, policy: POLICY });
  assert.deepEqual([r.prev, r.model], ["m-strong", "m-peer"]);
  const doc = JSON.parse(readFileSync(join(root, SELECTION_FILE), "utf8"));
  assert.equal(doc.accepted["reviewer-strong"].from, "user");
  assert.throws(
    () => acceptModel(root, "reviewer-vibes", "m-peer", { policy: POLICY }),
    /unknown role/,
  );
  assert.throws(
    () => acceptModel(root, "reviewer-strong", "Not An Id", { policy: POLICY }),
    /not a model id/,
  );
});

test("no --authoredBy resolves the floor against opus", () => {
  const r = resolve({ model: "m-mid", selection: sel("m-mid") });
  assert.equal(r.ok, false);
  assert.match(r.reason, /weaker than the author \(opus\)/);
  assert.equal(
    resolve({ selection: sel("m-mid") }).model,
    "m-strong",
    "a saved pick falls forward",
  );
  assert.equal(resolve({ selection: sel("m-mid"), authoredBy: "sonnet" }).ok, true);
  assert.equal(resolve({ selection: sel("m-peer"), authoredBy: "fable" }).ok, true, "peers");
  assert.throws(
    () => resolve({ selection: sel("m-strong"), authoredBy: "opuss" }),
    /unknown model tier/,
  );
});

test("a project tier raise or cost drop needs owner provenance, and is labelled owner-pinned", () => {
  const raise = { "m-mid": { tier: "opus", costClass: "low" } };
  const a = attestationFor("m-mid", POLICY, { attestations: raise });
  assert.equal(a.tier, "sonnet");
  assert.equal(a.costClass, "standard");
  assert.equal(a.notes.length, 2);
  assert.equal(
    resolve({ model: "m-mid", selection: sel("m-mid", { attestations: raise }) }).ok,
    false,
  );
  const owned = {
    "m-mid": { ...raise["m-mid"], attestedBy: "owner", reason: "owner said so", at: "2026-11-06" },
  };
  const b = attestationFor("m-mid", POLICY, { attestations: owned });
  assert.deepEqual([b.tier, b.costClass, b.label], ["opus", "low", "owner-pinned (project)"]);
  assert.equal(b.provenance.reason, "owner said so");
  const lower = attestationFor("m-strong", POLICY, {
    attestations: { "m-strong": { tier: "haiku", costClass: "high" } },
  });
  assert.deepEqual(
    [lower.tier, lower.costClass, lower.label],
    ["haiku", "high", "project-lowered"],
  );
  const unseen = attestationFor("m-new", POLICY, { attestations: { "m-new": { tier: "opus" } } });
  assert.deepEqual([unseen.tier, unseen.known], ["sonnet", false]);
  assert.match(unseen.notes.join(" "), /tier raise to opus without owner provenance: ignored/);
});

test("every model id is approved; only the floor or the owner's own ceiling stops one", () => {
  const r = resolve({
    selection: sel("m-unknown"),
    catalog: fresh("m-unknown"),
    authoredBy: "sonnet",
  });
  assert.deepEqual([r.ok, r.tier], [true, "sonnet"]);
  assert.match(r.warnings.join(" "), /no known family \("unknown"\)/);
  const pricey = sanitizeModelsPolicy({
    models: { codex: { families: { x: { tier: "fable", costClass: "high" } } } },
  });
  const owner = { costCeiling: "standard", costCeilingSet: { by: "owner", at: "2026-12-13" } };
  const c = resolveReviewer({
    policy: pricey,
    selection: sanitizeSelection(sel("m-x", owner)),
    catalog: fresh("m-x"),
  });
  assert.match(c.reason, /above this project's ceiling \(standard\)/);
});

test("missing from a stale or identity-changed catalog is a refresh request; --accept-unlisted runs it", () => {
  for (const state of ["stale", "identity-changed", "unreadable", "empty", "partial"]) {
    const r = resolve({ selection: sel("m-strong"), catalog: { state, models: [] } });
    assert.equal(r.status, "needs-refresh", state);
    assert.match(r.reason, /--refresh|--accept-unlisted/);
  }
  assert.equal(resolve({ selection: sel("m-strong"), catalog: fresh("m-peer") }).status, "fail");
  const ok = resolve({
    selection: sel("m-strong"),
    catalog: { state: "stale", models: [] },
    acceptUnlisted: true,
  });
  assert.equal(ok.ok, true);
  assert.match(ok.warnings.join(" "), /accept-unlisted/);
});

test("minCli uses the resolved executable's version; effort is checked on a fresh catalog", () => {
  const p = sanitizeModelsPolicy({
    models: { codex: { ...POLICY_DOC.models.codex, minCli: { "m-strong": "0.167.0" } } },
  });
  const base = { policy: p, selection: sel("m-strong"), catalog: fresh("m-strong") };
  assert.match(resolveReviewer({ ...base, cliVersion: "0.164.0" }).reason, /needs codex 0\.167\.0/);
  assert.equal(resolveReviewer({ ...base, cliVersion: "0.167.1" }).ok, true);
  assert.match(resolveReviewer(base).reason, /could not read the codex version/, "a STOP (Sol b)");
  assert.match(
    resolveReviewer({ ...base, cliVersion: "0.167.1", reasoning: "ultra" }).reason,
    /reasoning effort/,
  );
});

// ── Task 1: the family rule (owner, 2026-12-13), prices, and a merge that never loosens Astra ──
const ASTRA = "gpt-6.3-astra";
const SOL = "gpt-6.2-sol";
const freshAll = (...slugs) => ({
  state: "fresh",
  models: slugs.map((slug) => ({
    slug,
    reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
  })),
});

test("familyTierOf: sol opus, terra sonnet, astra fable with cap high and minCli 0.177.1", () => {
  assert.deepEqual(familyTierOf(SOL), {
    model: SOL,
    family: "sol",
    known: true,
    tier: "opus",
    authorTier: "opus",
    costClass: "standard",
    minEffort: "minimal",
    maxEffort: null,
    minCli: null,
  });
  assert.deepEqual(familyTierOf("gpt-6.1-terra"), {
    model: "gpt-6.1-terra",
    family: "terra",
    known: true,
    tier: "sonnet",
    authorTier: "sonnet",
    costClass: "low",
    minEffort: null,
    maxEffort: null,
    minCli: null,
  });
  assert.deepEqual(familyTierOf(ASTRA), {
    model: ASTRA,
    family: "astra",
    known: true,
    tier: "fable",
    authorTier: "fable",
    costClass: "high",
    minEffort: "low",
    maxEffort: "high",
    minCli: "0.177.1",
  });
});

test("an unknown family reviews as sonnet and authors as opus; gpt-7-sol-mini is family mini", () => {
  const f = familyTierOf("gpt-7-sol-mini");
  assert.deepEqual(
    [f.family, f.known, f.tier, f.authorTier, f.costClass],
    ["mini", false, "sonnet", "opus", "standard"],
  );
  assert.deepEqual([f.minEffort, f.maxEffort, f.minCli], [null, null, null]);
  assert.equal(familyTierOf("Not An Id"), null);
});

test('costClassOfPrice bands: 5 low, 10 standard, 20 standard, 40 high, "x" null', () => {
  const c = (outputPerMTok) => costClassOfPrice({ inputPerMTok: 1, outputPerMTok });
  assert.deepEqual(
    [c(5), c(10), c(20), c(40), c("x")],
    ["low", "standard", "standard", "high", null],
  );
  assert.equal(costClassOfPrice(null), null);
});

test("a policy astra entry without maxEffort, or with xhigh, keeps the high cap (Sol a)", () => {
  for (const astra of [{ tier: "fable" }, { tier: "fable", maxEffort: "xhigh" }]) {
    const p = sanitizeModelsPolicy({ models: { codex: { families: { astra } } } });
    assert.equal(p.families.astra.maxEffort, "high", JSON.stringify(astra));
    assert.equal(familyTierOf(ASTRA, p.families).maxEffort, "high");
    assert.equal(p.families.astra.minCli, "0.177.1");
  }
});

test("a policy entry may tighten the cap and raise minCli, never loosen either", () => {
  const fam = (astra) =>
    sanitizeModelsPolicy({ models: { codex: { families: { astra } } } }).families.astra;
  const tight = fam({ tier: "fable", maxEffort: "medium", minCli: "0.180.0" });
  assert.deepEqual([tight.maxEffort, tight.minCli], ["medium", "0.180.0"]);
  const loose = fam({ tier: "fable", maxEffort: "max", minCli: "0.100.0", minEffort: "none" });
  assert.deepEqual([loose.maxEffort, loose.minCli, loose.minEffort], ["high", "0.177.1", "low"]);
  const bad = fam({ tier: "mythic", costClass: "free", maxEffort: "warp", minCli: "soon" });
  assert.deepEqual(bad, {
    tier: "fable",
    costClass: "high",
    minEffort: "low",
    maxEffort: "high",
    minCli: "0.177.1",
  });
  const p = sanitizeModelsPolicy({
    models: {
      codex: {
        families: { nova: { tier: "opus", maxEffort: "medium" }, "Bad Token": { tier: "opus" } },
      },
    },
  });
  assert.deepEqual(p.families.nova, { tier: "opus", costClass: "standard", maxEffort: "medium" });
  assert.deepEqual(Object.keys(p.families), ["sol", "terra", "astra", "nova"]);
});

test("an old policy doc (no families, no minCli, costCeiling standard) keeps Astra's minCli and the high ceiling (Sol b)", () => {
  const old = sanitizeModelsPolicy({
    models: {
      codex: { recommended: { "reviewer-strong": "gpt-5.6-terra" }, costCeiling: "standard" },
    },
  });
  assert.equal(old.costCeiling, "high");
  assert.deepEqual(old.minCli, {});
  const a = attestationFor(ASTRA, old);
  assert.deepEqual([a.tier, a.maxEffort, a.minCli], ["fable", "high", "0.177.1"]);
  const lower = sanitizeModelsPolicy({ models: { codex: { minCli: { [ASTRA]: "0.170.0" } } } });
  assert.equal(attestationFor(ASTRA, lower).minCli, "0.177.1", "a lower policy minCli never wins");
  const higher = sanitizeModelsPolicy({ models: { codex: { minCli: { [ASTRA]: "0.180.0" } } } });
  assert.equal(attestationFor(ASTRA, higher).minCli, "0.180.0");
});

const PRICED = sanitizeModelsPolicy({
  models: {
    codex: {
      pricing: {
        asOf: "2026-12-13",
        models: {
          [SOL]: { inputPerMTok: 2, outputPerMTok: 10, source: "aggregators" },
          "gpt-5.6-terra": { inputPerMTok: 2, outputPerMTok: 12, source: "check" },
          "m-bad": { inputPerMTok: -1, outputPerMTok: 5 },
        },
      },
    },
  },
});

test("a priced model's cost class comes from its price; unpriced uses the family default", () => {
  assert.deepEqual(Object.keys(PRICED.pricing.models), [SOL, "gpt-5.6-terra"]);
  const sol = attestationFor(SOL, PRICED);
  assert.deepEqual(sol.price, {
    inputPerMTok: 2,
    outputPerMTok: 10,
    source: "aggregators",
    asOf: "2026-12-13",
  });
  assert.equal(sol.costClass, "standard");
  assert.equal(
    attestationFor("gpt-5.6-terra", PRICED).costClass,
    "standard",
    "price beats terra's low",
  );
  const astra = attestationFor(ASTRA, PRICED);
  assert.deepEqual([astra.costClass, astra.price], ["high", null]);
  assert.deepEqual(sanitizeModelsPolicy({}).pricing, { asOf: null, models: {} });
});

test("a project pin raising a priced sol to high wins over the price class; a lower pin without owner provenance is ignored", () => {
  const pin = (e) =>
    attestationFor(SOL, PRICED, { attestations: { [SOL]: { tier: "opus", ...e } } });
  assert.equal(pin({ costClass: "high" }).costClass, "high");
  const low = pin({ costClass: "low" });
  assert.equal(low.costClass, "standard");
  assert.match(low.notes.join(" "), /cost-class drop to low without owner provenance: ignored/);
  const owned = pin({
    costClass: "low",
    attestedBy: "owner",
    reason: "owner said so",
    at: "2026-12-13",
  });
  assert.equal(owned.costClass, "low");
});

test("compatibility: a pre-existing selection with costCeiling standard and no owner stamp leaves the ceiling at high; with the owner stamp, standard binds", () => {
  const legacy = sanitizeSelection({ ...sel(ASTRA), costCeiling: "standard" });
  assert.equal(legacy.costCeiling, null);
  const base = {
    policy: PRICED,
    catalog: freshAll(ASTRA),
    cliVersion: "0.177.1",
    authoredBy: "opus",
  };
  assert.equal(resolveReviewer({ ...base, selection: legacy }).ok, true);
  const owned = sanitizeSelection({
    ...sel(ASTRA),
    costCeiling: "standard",
    costCeilingSet: { by: "owner", at: "2026-12-13" },
  });
  assert.equal(owned.costCeiling, "standard");
  assert.match(
    resolveReviewer({ ...base, selection: owned }).reason,
    /above this project's ceiling \(standard\)/,
  );
});

test("ensureSelection writes no costCeiling into a new selection file", () => {
  const root = makeTempDir("codex-models-");
  const { selection } = ensureSelection(root, PRICED, { now: NOW });
  const doc = JSON.parse(readFileSync(join(root, SELECTION_FILE), "utf8"));
  assert.equal("costCeiling" in doc, false);
  assert.equal(selection.costCeiling, null);
});

test("attestationFor never returns null for a valid id; a project pin keeps min/maxEffort and minCli", () => {
  const nova = attestationFor("gpt-9-nova", PRICED);
  assert.deepEqual(
    [nova.known, nova.tier, nova.source, nova.label],
    [false, "sonnet", "family", "no known family"],
  );
  assert.equal(attestationFor("Not An Id", PRICED), null);
  const pinned = attestationFor(ASTRA, PRICED, { attestations: { [ASTRA]: { tier: "sonnet" } } });
  assert.deepEqual(
    [pinned.tier, pinned.source, pinned.minEffort, pinned.maxEffort, pinned.minCli],
    ["sonnet", "project", "low", "high", "0.177.1"],
  );
  assert.equal(attestationFor(SOL, PRICED).label, "family sol");
});

test('versionBelow is SemVer: 0.177.1-beta.1 < 0.177.1 = 0.177.1 < 0.177.2; "x" is unparseable', () => {
  assert.equal(versionBelow("0.177.1-beta.1", "0.177.1"), true);
  assert.equal(versionBelow("0.177.1", "0.177.1"), false);
  assert.equal(versionBelow("0.177.1", "0.177.2"), true);
  assert.equal(versionBelow("0.177.2", "0.177.1"), false);
  assert.equal(versionBelow("0.177.1-alpha", "0.177.1-beta.1"), true);
  assert.equal(versionBelow("codex-cli 0.177.1", "0.177.1"), false);
  assert.equal(parseVersion("x"), null);
  assert.equal(versionBelow("x", "0.177.1"), true, "unparseable fails closed");
});

// ── Task 2: the resolver follows the family (effort window, effective minCli, floor wording) ──
const TERRA = "gpt-6.1-terra";
const REC = sanitizeModelsPolicy({
  models: { codex: { recommended: { "reviewer-strong": SOL }, priorDefault: TERRA } },
});
const r2 = (o) =>
  resolveReviewer({
    policy: REC,
    catalog: freshAll(ASTRA, SOL, TERRA),
    cliVersion: "0.177.1",
    authoredBy: "opus",
    ...o,
  });

test('codex-resolve: gpt-6.3-astra at --reasoning max stops: capped at "high"; persistent and an unknown effort stop too', () => {
  assert.match(r2({ selection: sel(ASTRA), reasoning: "max" }).reason, /capped at "high"/);
  assert.match(r2({ selection: sel(ASTRA), reasoning: "persistent" }).reason, /capped at "high"/);
  const turbo = r2({ selection: sel(ASTRA), reasoning: "turbo" });
  assert.equal(turbo.ok, false);
  assert.match(turbo.reason, /"turbo" is not a known reasoning effort/);
  for (const reasoning of ["low", "medium", "high", undefined])
    assert.equal(r2({ selection: sel(ASTRA), reasoning }).ok, true, String(reasoning));
});

test("codex-resolve: gpt-6.3-astra at none or minimal stops with --accept-unlisted and no catalog entry; gpt-6.2-sol at none stops", () => {
  for (const reasoning of ["none", "minimal"]) {
    const r = r2({
      selection: sel(ASTRA),
      reasoning,
      acceptUnlisted: true,
      catalog: { state: "stale", models: [] },
    });
    assert.equal(r.ok, false, reasoning);
    assert.match(r.reason, /needs reasoning effort "low" or higher/, reasoning);
  }
  assert.match(
    r2({ selection: sel(SOL), reasoning: "none" }).reason,
    /needs reasoning effort "minimal" or higher/,
  );
  const unlisted = { acceptUnlisted: true, catalog: { state: "stale", models: [] } };
  assert.equal(r2({ selection: sel(SOL), reasoning: "minimal", ...unlisted }).ok, true);
});

test("codex-resolve: the cap reason is reachable with no spawn", () => {
  // Eligible ceiling (default high), CLI at Astra's minimum, a fresh catalog that LISTS max: only
  // the family cap can stop it. Pure function: no codex process, no spend.
  const r = r2({ selection: sel(ASTRA), reasoning: "max" });
  assert.deepEqual([r.ok, r.status], [false, "fail"]);
  assert.match(r.reason, /gpt-6\.3-astra is capped at "high" \(family astra\)/);
});

test("codex-resolve: with an effective minCli, a missing, malformed or prerelease-below CLI version stops; a stable version at the minimum passes", () => {
  for (const cliVersion of [null, undefined, "codex-cli unknown"]) {
    const r = r2({ selection: sel(ASTRA), cliVersion });
    assert.equal(r.ok, false, String(cliVersion));
    assert.match(
      r.reason,
      /could not read the codex version; gpt-6\.3-astra needs 0\.177\.1 or later/,
    );
  }
  assert.match(
    r2({ selection: sel(ASTRA), cliVersion: "0.177.1-beta.1" }).reason,
    /needs codex 0\.177\.1 or later/,
  );
  assert.equal(r2({ selection: sel(ASTRA), cliVersion: "0.177.1" }).ok, true);
  assert.equal(r2({ selection: sel(SOL), cliVersion: null }).ok, true, "no minimum, no stop");
});

test('codex-resolve: an explicit --model terra for opus work is refused with "family terra -> sonnet"', () => {
  const r = r2({ model: TERRA, selection: sel(SOL) });
  assert.equal(r.ok, false);
  assert.match(
    r.reason,
    /reviewer floor: gpt-6\.1-terra is family terra -> sonnet, weaker than the author \(opus\)/,
  );
  assert.doesNotMatch(r.reason, /models accept/, "no owner step is ever required");
  assert.equal(r2({ model: TERRA, selection: sel(SOL), authoredBy: "sonnet" }).ok, true);
});

// Owner rule (2026-12-14): "All codex models should be accessible regardless!" With no --model, a
// saved reviewer below the floor (or none) falls forward to the recommendation; never a refusal.
const fileSel = (accepted) => {
  const root = makeTempDir("codex-models-");
  if (accepted) put(root, SELECTION_FILE, { accepted });
  const p = join(root, SELECTION_FILE);
  const before = accepted ? readFileSync(p, "utf8") : null;
  const unchanged = () => (accepted ? readFileSync(p, "utf8") === before : !existsSync(p));
  return { selection: currentSelection(root, REC), unchanged };
};

test("codex-resolve fall-forward: no selection resolves the recommendation with a warning; nothing written", () => {
  const r = r2({ selection: { accepted: {}, attestations: {} } });
  assert.deepEqual([r.ok, r.model, r.tier], [true, SOL, "opus"], r.reason);
  assert.match(r.warnings.join(" "), /no reviewer-strong selection: running gpt-6\.2-sol/);
  const f = fileSel(null);
  assert.equal(r2({ selection: f.selection }).model, SOL);
  assert.ok(f.unchanged(), "the selection file is never written");
});

test("codex-resolve fall-forward: a migration-seeded terra selection with an opus author resolves gpt-6.2-sol with a warning", () => {
  const f = fileSel({ "reviewer-strong": { model: TERRA, from: "migration" } });
  const r = r2({ selection: f.selection });
  assert.deepEqual([r.ok, r.model, r.tier], [true, SOL, "opus"], r.reason);
  assert.match(r.warnings.join(" "), /migration seed gpt-6\.1-terra .*running gpt-6\.2-sol/);
  assert.doesNotMatch(r.warnings.join(" "), /models accept reviewer-strong/);
  assert.ok(f.unchanged());
});

test("codex-resolve fall-forward: an owner-chosen terra selection with an opus author resolves gpt-6.2-sol with a warning naming terra", () => {
  const f = fileSel({ "reviewer-strong": { model: TERRA, from: "user" } });
  const r = r2({ selection: f.selection });
  assert.deepEqual([r.ok, r.model], [true, SOL], r.reason);
  assert.match(
    r.warnings.join(" "),
    /your reviewer-strong pick gpt-6\.1-terra .*running gpt-6\.2-sol/,
  );
  assert.ok(f.unchanged());
  assert.equal(
    r2({ selection: f.selection, authoredBy: "sonnet" }).model,
    TERRA,
    "kept when eligible",
  );
});

test("codex-resolve fall-forward: an explicit --model gpt-5.6-terra with an opus author is still refused; the file is unchanged", () => {
  const f = fileSel({ "reviewer-strong": { model: TERRA, from: "migration" } });
  const r = r2({
    model: "gpt-5.6-terra",
    selection: f.selection,
    catalog: freshAll("gpt-5.6-terra", SOL),
  });
  assert.equal(r.ok, false);
  assert.match(r.reason, /reviewer floor: gpt-5\.6-terra is family terra -> sonnet/);
  assert.ok(f.unchanged());
});

test("codex-resolve fall-forward: without the recommendation the strongest eligible model runs; none eligible refuses", () => {
  const noRec = sanitizeModelsPolicy({ models: { codex: { priorDefault: TERRA } } });
  const r = r2({ policy: noRec, selection: sel(TERRA) });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.tier === "opus" || r.tier === "fable", true, r.model);
  const none = r2({ policy: noRec, selection: sel(TERRA), catalog: freshAll(TERRA) });
  assert.equal(none.ok, false);
  assert.match(none.reason, /no eligible Codex model/);
});

test("codex-resolve: gpt-6.2-sol reviews opus work with no attestation present", () => {
  assert.equal(Object.hasOwn(REC, "attestations"), false);
  const r = r2({ selection: sel(SOL) });
  assert.deepEqual([r.ok, r.tier, r.costClass], [true, "opus", "standard"]);
  assert.equal(r.attestation.label, "family sol");
});

test("the policy schema accepts families and pricing over the same effort scale; keeps legacy attestations", async () => {
  const { validateNode } = await import("../vfx-validate.mjs");
  const { EFFORTS } = await import("./codex-models.mjs");
  const schema = JSON.parse(
    readFileSync(new URL("../../schemas/tool-compat.schema.json", import.meta.url), "utf8"),
  );
  const doc = (codex) => ({ serial: 1, tools: {}, models: { codex } });
  const v = (codex) => validateNode(doc(codex), schema, schema);
  const fam = {
    tier: "fable",
    costClass: "high",
    minEffort: "low",
    maxEffort: "high",
    minCli: "0.177.1",
  };
  const row = { inputPerMTok: 8, outputPerMTok: 40, source: "page, 2026-12-13" };
  assert.deepEqual(
    v({ families: { astra: fam }, pricing: { asOf: "2026-12-13", models: { [ASTRA]: row } } }),
    [],
  );
  assert.notDeepEqual(v({ families: { astra: { ...fam, maxEffort: "warp" } } }), []);
  assert.notDeepEqual(
    v({ pricing: { asOf: "x", models: { [ASTRA]: { ...row, outputPerMTok: -1 } } } }),
    [],
  );
  assert.notDeepEqual(v({ pricing: { models: {} } }), [], "asOf is required");
  assert.deepEqual(schema.definitions.effort.enum, EFFORTS);
  assert.ok(
    schema.definitions.codexModels.properties.attestations,
    "legacy data older clients read",
  );
});
