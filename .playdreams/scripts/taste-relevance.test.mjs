// The RELEVANCE boundary on Jen's taste memory: which stored approval may bias a new generation,
// and which path identity joins an approval to an image. The store itself and the end-to-end
// Companion -> generation loop live in taste-memory.test.mjs.
//
// An asset key alone is not relevance. When the art direction changes, replaying the approved
// prompt drags the new generation back toward the look that was deliberately replaced — so an
// approval records the direction it was made under, and a mismatch drops the clause.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { generate, tasteClause } from "./jen-generate.mjs";
import { enterBudgetProject } from "./lib/generator-spend-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  appendApproved,
  fingerprintArtDirection,
  lastApproved,
  normRef,
  recordApproval,
} from "./taste-memory.mjs";

enterBudgetProject(); // generate() holds every run to a real budget

const AD_OLD = { palette: ["#111", "#eee"], mood: "grim" };
const AD_NEW = { palette: ["#ffb", "#0af"], mood: "sunny" };
const costRows = [
  { outcome: "pass", payloadRef: "art/hero_v2.png", assetKey: "hero", prompt: "a stoic knight" },
];

test("fingerprintArtDirection is key-order-independent, and absence is its own value", () => {
  assert.equal(
    fingerprintArtDirection({ a: 1, b: { c: 2, d: 3 } }),
    fingerprintArtDirection({ b: { d: 3, c: 2 }, a: 1 }),
  );
  assert.notEqual(fingerprintArtDirection(AD_OLD), fingerprintArtDirection(AD_NEW));
  assert.equal(fingerprintArtDirection(undefined), "");
  assert.equal(fingerprintArtDirection({}), "");
});

test("the taste clause applies for the SAME art direction and is dropped when it changed", () => {
  const p = join(makeTempDir("taste-ad-"), "approved.jsonl");
  recordApproval(
    { ref: "art/hero_v2.png", verdict: "approve" },
    { costs: costRows, path: p, artDirection: fingerprintArtDirection(AD_OLD) },
  );
  const rows = lastApproved("hero", 1, p);
  assert.equal(rows[0].artDirection, fingerprintArtDirection(AD_OLD));

  assert.match(
    tasteClause(rows, { fingerprint: fingerprintArtDirection(AD_OLD) }),
    /previously approved look/,
  );
  assert.equal(
    tasteClause(rows, { fingerprint: fingerprintArtDirection(AD_NEW) }),
    "",
    "same asset key, superseded art direction — no bias",
  );
  // Two absences match each other: a project with no art direction still gets its taste memory.
  const noAd = join(makeTempDir("taste-noad-"), "approved.jsonl");
  recordApproval(
    { ref: "art/hero_v2.png", verdict: "approve" },
    { costs: costRows, path: noAd, artDirection: "" },
  );
  assert.match(tasteClause(lastApproved("hero", 1, noAd), { fingerprint: "" }), /approved look/);
});

// One google-backend generation, returning the prompt text that was actually sent.
async function promptSentFor(req, tastePath, dir) {
  let sent = "";
  await generate(
    {
      backend: "google",
      model: "gemini-3-pro-image",
      prompt: "the knight again",
      size: "1024x1024",
      outPath: join(dir, `${req.assetKey}_out.png`),
      pricing: {},
      ...req,
    },
    {
      readTaste: (k, n) => lastApproved(k, n, tastePath),
      fetch: async (_url, init) => {
        sent = JSON.parse(init.body).contents[0].parts[0].text;
        return {
          ok: true,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      inline_data: {
                        mime_type: "image/png",
                        data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"),
                      },
                    },
                  ],
                },
              },
            ],
          }),
        };
      },
      writeFile: async () => {},
      appendCost: () => {},
      appendRun: () => {},
      now: () => "T",
      sleep: async () => {},
    },
  );
  return sent;
}

test("generate: the same key under a CHANGED art direction carries no taste clause", async () => {
  const dir = makeTempDir("taste-ad-gen-");
  const p = join(dir, "approved.jsonl");
  appendApproved(
    { key: "hero", prompt: "a stoic knight", artDirection: fingerprintArtDirection(AD_OLD) },
    p,
    () => "T1",
  );
  assert.match(
    await promptSentFor({ assetKey: "hero", artDirection: AD_OLD }, p, dir),
    /previously approved look for this asset: a stoic knight/,
  );
  assert.doesNotMatch(
    await promptSentFor({ assetKey: "hero", artDirection: AD_NEW }, p, dir),
    /previously approved look/,
  );
  // ...and --no-taste turns the read end off even when everything else matches.
  assert.doesNotMatch(
    await promptSentFor({ assetKey: "hero", artDirection: AD_OLD, noTaste: true }, p, dir),
    /previously approved look/,
  );
});

// ── path identity is the filesystem's, not one rule for everyone ─────────────
test("normRef folds case only where the filesystem does", () => {
  assert.equal(normRef("Art\\Hero.PNG", "win32"), "art/hero.png");
  assert.equal(normRef("./Art/Hero.PNG", "darwin"), "art/hero.png");
  assert.equal(normRef("./Art/Hero.PNG", "linux"), "Art/Hero.PNG");
  assert.notEqual(normRef("Art/Hero.png", "linux"), normRef("art/hero.png", "linux"));
});

test("recordApproval joins by path case only on a case-insensitive filesystem", () => {
  const rows = [{ outcome: "pass", payloadRef: "art/Hero.png", assetKey: "hero", prompt: "p" }];
  const win = join(makeTempDir("taste-win-"), "approved.jsonl");
  assert.equal(
    recordApproval(
      { ref: "art/hero.png", verdict: "approve" },
      { costs: rows, path: win, platform: "win32", artDirection: "" },
    )?.key,
    "hero",
  );
  const posix = join(makeTempDir("taste-posix-"), "approved.jsonl");
  assert.equal(
    recordApproval(
      { ref: "art/hero.png", verdict: "approve" },
      { costs: rows, path: posix, platform: "linux", artDirection: "" },
    ),
    null,
    "art/hero.png and art/Hero.png are two different files on Linux",
  );
});
