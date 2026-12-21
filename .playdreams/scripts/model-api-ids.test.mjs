import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  attestationFor,
  currentSelection,
  idOk,
  migrationSeed,
  resolveReviewer,
} from "./lib/codex-models.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  CODEX_FAMILY_TIERS,
  DEFAULT_CODEX_REVIEW_MODEL,
  loadCodexModels,
} from "./model-api-ids.mjs";
import { TIER_RANK } from "./model-router.mjs";

// model-api-ids.mjs is a LOADER over the policy data (tool-compat.json models.codex merged over the
// built-in families): nothing below comes from a literal in the module.

test("the family rule (owner, 2026-12-13): sol -> opus, terra -> sonnet, astra -> fable", () => {
  assert.ok(Object.keys(CODEX_FAMILY_TIERS).length > 0);
  for (const [f, tier] of Object.entries(CODEX_FAMILY_TIERS))
    assert.ok(Object.hasOwn(TIER_RANK, tier), `${f} claims unknown tier ${tier}`);
  const { sol, terra, astra } = CODEX_FAMILY_TIERS;
  assert.deepEqual({ sol, terra, astra }, { sol: "opus", terra: "sonnet", astra: "fable" });
});

test("the old default (the migration's fallback seed) is a model id", () => {
  assert.ok(idOk(DEFAULT_CODEX_REVIEW_MODEL));
});

test("the module holds no string literal at all beyond its import specifiers", () => {
  const src = readFileSync(new URL("./model-api-ids.mjs", import.meta.url), "utf8");
  const code = src.replace(/^\s*\/\/.*$/gm, "");
  const literals = [...code.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(
    literals.filter((l) => !/^(node:url|\.\/lib\/codex-models\.mjs|\.\.\/\.\.)$/.test(l)),
    [],
  );
});

// ── Task 3: the shipped policy data (owner edit 2026-12-13). Red until the owner's STOP edit. ──
const ASTRA = "gpt-6.3-astra";
const SOL = "gpt-6.2-sol";

test("gpt-6.3-astra: fable, cap high, minCli 0.177.1, cost high at $40 out", () => {
  const p = loadCodexModels();
  const a = attestationFor(ASTRA, p);
  assert.deepEqual(
    [a.tier, a.maxEffort, a.minCli, a.costClass],
    ["fable", "high", "0.177.1", "high"],
  );
  assert.equal(p.minCli[ASTRA], "0.177.1", "the policy carries it too, for older clients");
  assert.equal(a.price?.outputPerMTok, 40);
});

test("recommended reviewer-strong and priorDefault are gpt-6.2-sol: opus at cost standard; gpt-6.1-terra is cost low", () => {
  const p = loadCodexModels();
  assert.equal(p.recommended["reviewer-strong"], SOL);
  assert.equal(p.priorDefault, SOL);
  const a = attestationFor(SOL, p);
  assert.deepEqual([a.tier, a.costClass, a.price?.outputPerMTok], ["opus", "standard", 10]);
  const t = attestationFor("gpt-6.1-terra", p);
  assert.deepEqual([t.costClass, t.price?.outputPerMTok], ["low", 5]);
});

test("a first review with no selection and no run history seeds gpt-6.2-sol and passes the default (opus) floor", () => {
  const root = makeTempDir("model-api-ids-");
  const p = loadCodexModels();
  assert.equal(migrationSeed(root, p)["reviewer-strong"]?.model, SOL);
  const r = resolveReviewer({
    policy: p,
    selection: currentSelection(root, p),
    catalog: {
      state: "fresh",
      models: [{ slug: SOL, reasoningLevels: ["low", "medium", "high"] }],
    },
  });
  assert.deepEqual([r.ok, r.model, r.tier, r.author], [true, SOL, "opus", "opus"], r.reason);
});
