// `codex-review.mjs models …`: show / compare change nothing and spawn nothing; accept is the one
// writer (from: user) and prints the responsibility line; doctor reports a config.toml default
// model absent from the catalog without editing it. No codex process is ever started here.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { configDefaultModel, doctorText, modelsMain } from "./codex-review-models.mjs";
import { ACCEPT_NOTICE, SELECTION_FILE } from "./lib/codex-models.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const NOW = Date.parse("2026-11-06T12:00:00Z");
const put = (p, data) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
};
function fixture({ recommended = "m-strong", priorDefault = "m-strong" } = {}) {
  const root = makeTempDir("codex-models-cli-");
  put(join(root, ".playdreams/tool-compat.json"), {
    serial: 1,
    tools: {},
    models: {
      codex: {
        recommended: { "reviewer-strong": recommended },
        priorDefault,
        families: { strong: { tier: "opus" }, peer: { tier: "fable" } },
        pricing: {
          asOf: "2026-12-13",
          models: {
            "m-peer": { inputPerMTok: 2, outputPerMTok: 10, source: "fixture" },
            "m-terra": { inputPerMTok: 1, outputPerMTok: 5, source: "fixture" },
          },
        },
      },
    },
  });
  const home = makeTempDir("codex-home-");
  put(join(home, "models_cache.json"), {
    fetched_at: new Date(Date.now() - 60_000).toISOString(),
    client_version: "0.164.0",
    identity: "secret-identity",
    models: ["m-strong", "m-peer", "m-new", "m-terra"].map((slug, i) => ({
      slug,
      display_name: slug,
      description: `${slug} model.`,
      priority: i + 1,
      visibility: "list",
      supported_reasoning_levels: [{ effort: "high" }],
    })),
  });
  put(
    join(home, "config.toml"),
    'model = "m-gone"\napi_key = "never-printed"\n[profiles.x]\nmodel = "m-strong"\n',
  );
  return { root, home };
}
async function run(args, f) {
  const prev = process.env.CODEX_HOME;
  process.env.CODEX_HOME = f.home;
  const out = [];
  try {
    const code = await modelsMain(args, { root: f.root, print: (s) => out.push(s), now: NOW });
    return { code, text: out.join("\n") };
  } finally {
    if (prev === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prev;
  }
}

test("show lists the accepted model, its family tier and cost, and the catalog, writing nothing", async () => {
  const f = fixture();
  const { code, text } = await run(["show"], f);
  assert.equal(code, 0);
  assert.match(text, /reviewer-strong\s+m-strong/);
  assert.match(text, /family strong -> opus, cost standard \(family default\)/);
  assert.match(text, /catalog: fresh/);
  assert.ok(!existsSync(join(f.root, SELECTION_FILE)), "show never writes the selection");
  assert.ok(!text.includes("secret-identity"));
});

test("accept is the one writer: from user, responsibility line, a notice for an unknown family", async () => {
  const f = fixture();
  const a = await run(["accept", "reviewer-strong", "m-peer"], f);
  assert.equal(a.code, 0);
  assert.ok(a.text.includes(ACCEPT_NOTICE));
  const doc = JSON.parse(readFileSync(join(f.root, SELECTION_FILE), "utf8"));
  assert.deepEqual(
    [doc.accepted["reviewer-strong"].model, doc.accepted["reviewer-strong"].from],
    ["m-peer", "user"],
  );
  const b = await run(["accept", "reviewer-strong", "m-new"], f);
  assert.match(b.text, /no known family \("new"\)/);
  assert.doesNotMatch(b.text, /attestation/);
  assert.equal((await run(["accept", "reviewer-strong"], f)).code, 1);
  assert.equal((await run(["accept", "reviewer-vibes", "m-peer"], f)).code, 1);
});

test("compare prints both sides and changes nothing", async () => {
  const f = fixture();
  const { code, text } = await run(["compare", "m-strong", "m-new"], f);
  assert.equal(code, 0);
  assert.match(text, /m-new model\./);
  assert.match(text, /no known family -> sonnet, cost standard \(family default\)/);
  assert.match(text, /evaluations: none \(not evaluated\)/);
  assert.match(text, /Nothing was changed/);
  assert.ok(!existsSync(join(f.root, SELECTION_FILE)));
});

test("doctor reports a config.toml default absent from the catalog and never prints other keys", () => {
  const f = fixture();
  const prev = process.env.CODEX_HOME;
  process.env.CODEX_HOME = f.home;
  try {
    const doctor = "  stored auth mode         chatgpt\n  stored API key           false\n";
    const text = doctorText(f.root, { bin: "/opt/codex", version: "0.167.0", doctor });
    assert.match(text, /version 0\.167\.0/);
    assert.match(text, /auth: ChatGPT login/);
    assert.match(text, /m-gone is absent from your current Codex catalog/);
    assert.match(text, /never edits that file/);
    assert.ok(!text.includes("never-printed"));
    assert.equal(
      readFileSync(join(f.home, "config.toml"), "utf8").includes('model = "m-gone"'),
      true,
    );
  } finally {
    if (prev === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prev;
  }
  assert.equal(configDefaultModel('[x]\nmodel = "a"'), null, "only the top-level key");
});

test("models ceiling is the owner's writer of the cost ceiling and refuses an unknown class", async () => {
  const f = fixture();
  const bad = await run(["ceiling", "free"], f);
  assert.equal(bad.code, 1);
  assert.match(bad.text, /unknown cost class/);
  const ok = await run(["ceiling", "standard"], f);
  assert.equal(ok.code, 0);
  assert.match(ok.text, /cost ceiling high -> standard/);
  const sel = JSON.parse(readFileSync(join(f.root, SELECTION_FILE), "utf8"));
  assert.equal(sel.costCeiling, "standard");
  assert.equal(sel.costCeilingSet.by, "owner");
  assert.equal((await run(["ceiling"], f)).code, 1);
});

test("an unknown models command fails with the usage", async () => {
  const { code, text } = await run(["vibes"], fixture());
  assert.equal(code, 1);
  assert.match(text, /show \| accept/);
});

test('codex-review-models: show prints "approved for review: every Codex model", the families line, and "prices: N model(s), as of <asOf>"', async () => {
  const f = fixture();
  const { text } = await run(["show"], f);
  assert.match(text, /approved for review: every Codex model/);
  assert.match(
    text,
    /families: sol -> opus \(cost standard, effort >= minimal\), terra -> sonnet \(cost low\), astra -> fable \(cost high, effort low\.\.high, codex >= 0\.177\.1\), strong -> opus \(cost standard\), peer -> fable \(cost standard\); any other -> sonnet \(cost standard\)/,
  );
  assert.match(text, /prices: 2 model\(s\), as of 2026-12-13/);
  assert.match(text, /cost ceiling: high/);
  assert.doesNotMatch(text, /attested/i);
  assert.ok(!existsSync(join(f.root, SELECTION_FILE)), "show writes nothing");
});

test('codex-review-models: a priced line reads "cost standard ($2/$10 per MTok, 2026-12-13)"; unpriced reads "(family default)"', async () => {
  const f = fixture();
  const { text } = await run(["compare", "m-peer", "x-9-astra"], f);
  assert.match(
    text,
    /m-peer[\s\S]*family peer -> fable, cost standard \(\$2\/\$10 per MTok, 2026-12-13\)/,
  );
  assert.match(
    text,
    /x-9-astra[\s\S]*family astra -> fable, cost high \(family default\), effort low\.\.high/,
  );
  assert.match(text, /minCli:\s+0\.177\.1/);
  assert.ok(!existsSync(join(f.root, SELECTION_FILE)));
});

test("codex-review-models: a migration-seeded terra selection below the floor shows the automatic stand-in, never a required models accept; the selection file is unchanged", async () => {
  const f = fixture({ recommended: "m-strong", priorDefault: "m-terra" });
  put(join(f.root, SELECTION_FILE), {
    accepted: { "reviewer-strong": { model: "m-terra", from: "migration" } },
  });
  const before = readFileSync(join(f.root, SELECTION_FILE), "utf8");
  const { text } = await run(["show"], f);
  assert.match(text, /family terra -> sonnet, cost low \(\$1\/\$5 per MTok, 2026-12-13\)/);
  assert.match(
    text,
    /below the default reviewer floor \(opus\): those reviews run m-strong automatically/,
  );
  assert.doesNotMatch(text, /run: codex-review\.mjs models accept|only `models accept` changes/);
  assert.equal(readFileSync(join(f.root, SELECTION_FILE), "utf8"), before);
});
