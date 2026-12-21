import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { priceKnown } from "./cost-ledger.mjs";
import { profileFor } from "./image-model-profiles.mjs";
import {
  buildConfig,
  DEFAULT_OPENAI_IMAGE_MODEL,
  FLAT_KEY_COLOR,
  flatKeyColorFor,
  loadEnvFile,
  loadEnvLocalWins,
  mainCheckoutRoot,
  resolveConfig,
  resolveEthosPath,
} from "./jen-config.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { NATIVE_ALPHA_MODELS } from "./transparency.mjs";

test("resolveConfig fills _resolved from env and reports secretsPresent", () => {
  const raw = {
    generation: { runcomfy: { apiKeyEnv: "RC" }, gptImage2: { apiKeyEnv: "OAI" } },
    figma: { patEnv: "FP" },
    telegram: { botTokenEnv: "TG", chatIdEnv: "TGC" },
  };
  const env = { RC: "rc-tok", OAI: "oai-tok" };
  const c = resolveConfig(raw, env);
  assert.equal(c._resolved.runcomfyKey, "rc-tok");
  assert.equal(c._resolved.openaiKey, "oai-tok");
  assert.equal(c.secretsPresent.runcomfy, true);
  assert.equal(c.secretsPresent.figma, false);
  assert.equal(c.secretsPresent.telegram, false);
});

test("resolveEthosPath prefers project override when present", () => {
  const cfg = {
    ethos: {
      canonical: ".playdreams/personas/jen/ART_ETHOS.md",
      projectOverride: ".jen/art-ethos.md",
    },
  };
  assert.equal(resolveEthosPath(cfg, "/nonexistent-root"), ".playdreams/personas/jen/ART_ETHOS.md");
});

test("buildConfig: code defaults when env is empty (no .jen/config.json needed)", () => {
  const c = buildConfig({});
  assert.equal(c.generation.backend, "runcomfy");
  assert.equal(c.figma.enabled, false);
  assert.equal(c.telegram.enabled, false);
  assert.equal(c.costLedger.monthlyBudgetUsd, 10);
  assert.equal(c.costLedger.requireApprovalAboveUsd, 0.5);
  assert.ok(
    c.costLedger.pricing["gpt-image-2"]["1024x1536"].high > 0,
    "pricing table is a default",
  );
  assert.equal(c.generation.runcomfy.apiKeyEnv, "RUNCOMFY_TOKEN");
});

test("buildConfig: user-tunable JEN_* vars override the defaults", () => {
  const c = buildConfig({
    JEN_DEFAULT_ART_TOOL: "comfyui-local",
    JEN_FIGMA_ENABLED: "true",
    JEN_MONTHLY_BUDGET_USD: "25",
    JEN_APPROVAL_ABOVE_USD: "2",
    JEN_COMFYUI_URL: "http://localhost:9000",
  });
  assert.equal(c.generation.backend, "comfyui-local");
  assert.equal(c.generation.comfyuiLocal.url, "http://localhost:9000");
  assert.equal(c.figma.enabled, true);
  assert.equal(c.costLedger.monthlyBudgetUsd, 25);
  assert.equal(c.costLedger.requireApprovalAboveUsd, 2);
});

test("buildConfig: JEN_DEFAULT_ART_TOOL wins; JEN_BACKEND still honored as a back-compat fallback", () => {
  assert.equal(buildConfig({ JEN_DEFAULT_ART_TOOL: "openai" }).generation.backend, "openai");
  assert.equal(buildConfig({ JEN_BACKEND: "openai" }).generation.backend, "openai");
  assert.equal(
    buildConfig({ JEN_DEFAULT_ART_TOOL: "comfyui-local", JEN_BACKEND: "openai" }).generation
      .backend,
    "comfyui-local",
  );
});

test("loadEnvFile parses KEY=VALUE, skips comments, first value wins", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = makeTempDir("jen-env-");
  const f = join(dir, ".env");
  writeFileSync(f, "# comment\nJEN_BACKEND=openai\nJEN_MONTHLY_BUDGET_USD = 7 \nEMPTY=\n");
  try {
    const env = { JEN_BACKEND: "preset" }; // preset wins (first-wins)
    loadEnvFile(f, env);
    assert.equal(env.JEN_BACKEND, "preset");
    assert.equal(env.JEN_MONTHLY_BUDGET_USD, "7");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadEnvLocalWins: LOCAL .env wins over a same-named base (OS) var, empty never clobbers, file-first-wins", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = makeTempDir("jen-localwins-");
  // .env sets GODOT_BIN + BLANK=""; .env.local sets GODOT_BIN (loses file-first-wins) + ONLY_LOCAL.
  writeFileSync(join(dir, ".env"), "GODOT_BIN=/env/4.7.exe\nBLANK=\nSHARED=from-dotenv\n");
  writeFileSync(join(dir, ".env.local"), "GODOT_BIN=/local/should-lose.exe\nONLY_LOCAL=yes\n");
  try {
    // base carries a STALE OS GODOT_BIN and a real BLANK the empty file value must NOT wipe.
    const base = { GODOT_BIN: "/os/4.6.2.exe", BLANK: "real-os-value", OS_ONLY: "kept" };
    const out = loadEnvLocalWins(dir, base);
    assert.equal(out, base, "returns the mutated base object");
    assert.equal(base.GODOT_BIN, "/env/4.7.exe", "project .env value overrides the OS var");
    assert.equal(
      base.BLANK,
      "real-os-value",
      "an empty file value must NOT clobber a real base value",
    );
    assert.equal(base.SHARED, "from-dotenv", "a file-only var is added");
    assert.equal(base.ONLY_LOCAL, "yes", ".env.local-only var is added");
    assert.equal(base.OS_ONLY, "kept", "a base-only var survives untouched");
    // file-first-wins: .env's GODOT_BIN beats .env.local's (never the OS one)
    assert.notEqual(base.GODOT_BIN, "/local/should-lose.exe", ".env beats .env.local");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadEnvLocalWins: with no files on disk, base is returned unchanged (no throw)", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = makeTempDir("jen-localwins-empty-");
  try {
    const base = { GODOT_BIN: "/os/4.6.2.exe" };
    loadEnvLocalWins(dir, base);
    assert.equal(base.GODOT_BIN, "/os/4.6.2.exe", "no .env → OS value survives as the fallback");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mainCheckoutRoot: parent of the git-common-dir; null when not a repo", () => {
  // Worktree: --git-common-dir points at the MAIN repo's .git (absolute) → its parent is main root.
  assert.equal(
    mainCheckoutRoot("/any/worktree", () => "/main/checkout/.git"),
    resolve("/main/checkout"),
  );
  // Normal checkout: --git-common-dir is a RELATIVE ".git" → parent resolves to cwd unchanged.
  assert.equal(
    mainCheckoutRoot("/main/checkout", () => ".git"),
    resolve("/main/checkout"),
  );
  // Not a repo / git absent: fails open.
  assert.equal(
    mainCheckoutRoot("/whatever", () => null),
    null,
  );
});

test("loadEnvLocalWins: a worktree with no .env resolves the key from the MAIN checkout root", async () => {
  const { writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const worktree = makeTempDir("jen-worktree-");
  const mainRoot = makeTempDir("jen-mainroot-");
  // The real .env lives ONLY in the main checkout (gitignored → never copied into the worktree).
  writeFileSync(join(mainRoot, ".env"), "OPENAI_API_KEY=main-secret\nSHARED=from-main\n");
  // The worktree carries its own .env.local, whose value must win over the main root's.
  writeFileSync(join(worktree, ".env.local"), "SHARED=from-worktree\n");
  try {
    const base = {};
    loadEnvLocalWins(worktree, base, [".env", ".env.local"], mainRoot);
    assert.equal(base.OPENAI_API_KEY, "main-secret", "key resolved from the main checkout .env");
    assert.equal(base.SHARED, "from-worktree", "the local worktree value wins over the main root");
  } finally {
    rmSync(worktree, { recursive: true, force: true });
    rmSync(mainRoot, { recursive: true, force: true });
  }
});

test("loadEnvLocalWins: a normal checkout (mainRoot === root) reads the local files only", async () => {
  const { writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const dir = makeTempDir("jen-normalcheckout-");
  writeFileSync(join(dir, ".env"), "OPENAI_API_KEY=local-secret\n");
  try {
    const base = {};
    // mainRoot equals root → the guard skips the redundant second read; behavior unchanged.
    loadEnvLocalWins(dir, base, [".env", ".env.local"], dir);
    assert.equal(base.OPENAI_API_KEY, "local-secret");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildConfig exposes the gemini (google) backend with a default model + pricing", () => {
  const cfg = buildConfig({});
  assert.equal(cfg.generation.gemini.provider, "google");
  assert.equal(cfg.generation.gemini.apiKeyEnv, "GEMINI_API_KEY");
  assert.equal(cfg.generation.gemini.model, "gemini-3-pro-image");
  assert.ok(cfg.costLedger.pricing["gemini-3-pro-image"].perImageUsd > 0);
  assert.ok(cfg.costLedger.pricing["gemini-3.1-flash-image"].perImageUsd > 0);
});

test("resolveConfig resolves the gemini key + secretsPresent.google", () => {
  const cfg = resolveConfig(buildConfig({ GEMINI_API_KEY: "k" }), { GEMINI_API_KEY: "k" });
  assert.equal(cfg._resolved.geminiKey, "k");
  assert.equal(cfg.secretsPresent.google, true);
});

test("JEN_GEMINI_MODEL overrides the default gemini model", () => {
  assert.equal(
    buildConfig({ JEN_GEMINI_MODEL: "gemini-3.1-flash-image" }).generation.gemini.model,
    "gemini-3.1-flash-image",
  );
});

test("flatKeyColorFor resolves the PER-BACKEND entry, falling back to the shared constant", () => {
  // Both entries read JEN_FLATKEY_COLOR today, but the shape lets them diverge — resolving through
  // the entry is what keeps the prompt naming the color jen-remove-bg will actually strip.
  const cfg = buildConfig({ JEN_FLATKEY_COLOR: "#00FF00" });
  assert.equal(flatKeyColorFor("nano-banana", cfg), "#00FF00");
  assert.equal(flatKeyColorFor("gpt-image-2", cfg), "#00FF00");
  assert.notEqual(flatKeyColorFor("nano-banana", cfg), FLAT_KEY_COLOR); // not the bare constant
  // flux/runcomfy has its OWN entry now (it leans on the flat key hardest — no native alpha).
  assert.equal(flatKeyColorFor("flux", cfg), "#00FF00");
  // A family with no entry at all (sdxl) still honours JEN_FLATKEY_COLOR via the shared
  // generation-level value — falling through to the raw constant is what let the prompt paint one
  // color while jen-remove-bg stripped another.
  assert.equal(flatKeyColorFor("sdxl", cfg), "#00FF00");
  // Only a missing config falls back to the constant.
  assert.equal(flatKeyColorFor("nano-banana", undefined), FLAT_KEY_COLOR);
});

test("a per-entry flatKeyColor override wins over the constant independently", () => {
  const cfg = {
    generation: {
      gemini: { flatKeyColor: "#123456" },
      gptImage2: {},
      runcomfy: { flatKeyColor: "#abcdef" },
    },
  };
  assert.equal(flatKeyColorFor("nano-banana", cfg), "#123456");
  assert.equal(flatKeyColorFor("flux", cfg), "#abcdef"); // its own entry, independent of gemini
  assert.equal(flatKeyColorFor("gpt-image-2", cfg), FLAT_KEY_COLOR); // entry present but unset
});

test("PRICING covers every native-alpha model unless its profile declares it unpriced", () => {
  const pricing = buildConfig({}).costLedger.pricing;
  for (const model of NATIVE_ALPHA_MODELS) {
    // An explicitly unpriced model (no published per-image figure) is gated behind approval instead.
    if (profileFor(model)?.unpriced) continue;
    for (const size of ["1024x1024", "1536x1024", "1024x1536"])
      for (const quality of ["low", "medium", "high"])
        assert.equal(
          priceKnown({ provider: "openai", model, size, quality, pricing }),
          true,
          `${model}/${size}/${quality} must be priced — an allowlisted model with no price makes runBatch refuse every item that uses it`,
        );
  }
});

test("PRICING prices xhigh and max from the calculator and leaves auto unpriced ON PURPOSE", () => {
  const pricing = buildConfig({}).costLedger.pricing;
  assert.equal(pricing[DEFAULT_OPENAI_IMAGE_MODEL]["1024x1024"].xhigh, 0.09366);
  assert.equal(pricing[DEFAULT_OPENAI_IMAGE_MODEL]["1024x1024"].max, 0.21072);
  for (const quality of ["auto"])
    assert.equal(
      priceKnown({
        provider: "openai",
        model: DEFAULT_OPENAI_IMAGE_MODEL,
        size: "1024x1024",
        quality,
        pricing,
      }),
      false,
      `${quality} depends on the generated image; it must block the spend until the operator declares one, not carry a made-up number`,
    );
});

test("buildConfig: the openai backend's configured model IS the shared default", () => {
  // The CLI reads the model from config (buildGenerateReq), not from jen-generate's own fallback,
  // so a config left on the old id would keep every CLI run on gpt-image-2 while the library
  // default moved. Two places, one value.
  assert.equal(buildConfig({}).generation.gptImage2.model, "gpt-image-2.5-flare");
  assert.equal(buildConfig({}).generation.gptImage2.model, DEFAULT_OPENAI_IMAGE_MODEL);
});
