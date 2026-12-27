import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { handleReply } from "./companion-serve.mjs";
import { generate, tasteClause } from "./jen-generate.mjs";
import { enterBudgetProject } from "./lib/generator-spend-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { appendApproved, lastApproved, readApproved, recordApproval } from "./taste-memory.mjs";

enterBudgetProject(); // generate() holds every run to a real budget

test("appendApproved + lastApproved returns last N for a key", () => {
  const p = join(makeTempDir("taste-"), "approved.jsonl");
  appendApproved({ key: "hero", payloadRef: "a.png", prompt: "p1" }, p, () => "T1");
  appendApproved({ key: "hero", payloadRef: "b.png", prompt: "p2" }, p, () => "T2");
  appendApproved({ key: "villain", payloadRef: "c.png", prompt: "p3" }, p, () => "T3");
  const last = lastApproved("hero", 1, p);
  assert.equal(last.length, 1);
  assert.equal(last[0].payloadRef, "b.png");
});

const costRows = [
  { outcome: "pass", payloadRef: "art/hero_v2.png", assetKey: "hero", prompt: "a stoic knight" },
  {
    outcome: "pass",
    payloadRef: "art/villain_v1.png",
    assetKey: "villain",
    prompt: "a grinning imp",
  },
];
const reply = (over) => JSON.stringify({ scope: "page:art-hero", ...over });

// THE LIVENESS TEST. Taste memory shipped for months with no writer on the approval path
// and no reader on the generation path — a store that cost writes and taught nothing. This
// walks the whole loop end to end, and it is RELEVANCE that is asserted, not non-emptiness:
// approving the hero must not bias the villain.
test("workflow: approving an image in the Companion biases the next generation of that SAME asset", async () => {
  const dir = makeTempDir("taste-loop-");
  const tastePath = join(dir, "approved.jsonl");
  const repliesPath = join(dir, "replies.events");
  const taste = { costs: costRows, path: tastePath, now: () => "T1" };

  // 1. the human clicks approve on a generated image in the Companion
  await handleReply(reply({ ref: "art/hero_v2.png", verdict: "approve" }), repliesPath, taste);

  // 2. it is stored against the asset key the generator recorded, with its prompt
  const stored = lastApproved("hero", 1, tastePath);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].prompt, "a stoic knight");
  assert.equal(stored[0].payloadRef, "art/hero_v2.png");

  // 3. RELEVANCE: a different asset retrieves nothing — the store is keyed, not global
  assert.deepEqual(readApproved("villain", tastePath), []);

  // 4. the generation path for THAT key carries the approved look into the prompt
  let sent = "";
  await generate(
    {
      backend: "google",
      model: "gemini-3-pro-image",
      prompt: "the knight again",
      size: "1024x1024",
      outPath: join(dir, "hero_v3.png"),
      assetKey: "hero",
      pricing: {},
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
  assert.match(sent, /previously approved look for this asset: a stoic knight/);

  // 5. and an asset with NO approval history gets no bias at all
  assert.equal(tasteClause(lastApproved("villain", 1, tastePath)), "");
});

test("recordApproval ignores everything that is not an image approval", () => {
  const p = join(makeTempDir("taste-skip-"), "approved.jsonl");
  const opts = { costs: costRows, path: p, now: () => "T" };
  // not an approval
  assert.equal(recordApproval({ ref: "art/hero_v2.png", verdict: "changes" }, opts), null);
  // an approval of something with no image ref (a general comment on a page)
  assert.equal(recordApproval({ ref: "", verdict: "approve" }, opts), null);
  // an approval of an image no generation ever recorded — no key, so nothing retrievable
  assert.equal(recordApproval({ ref: "art/stock_tile.png", verdict: "approve" }, opts), null);
  assert.deepEqual(readApproved("hero", p), []);
});

test("recordApproval accepts the whole approve-family verdict vocabulary", () => {
  const p = join(makeTempDir("taste-verbs-"), "approved.jsonl");
  for (const verdict of ["approve", "Approved", " keep ", "ship"]) {
    const e = recordApproval({ ref: "art/hero_v2.png", verdict }, { costs: costRows, path: p });
    assert.equal(e?.key, "hero", `verdict ${verdict} should record`);
  }
  assert.equal(readApproved("hero", p).length, 4);
});
