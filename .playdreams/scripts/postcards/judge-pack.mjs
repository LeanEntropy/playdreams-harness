import "../lib/script-run.mjs";
// Build a BLIND judge pack from a sampler run.
//   node judge-pack.mjs --config postcard.config.json --run <label> --judge subagent|external
//                       [--consent "<who agreed, when>"] [--anchors anchors.json] [--rubric rubric.md]
//
// The pack (<run>/judge-pack/) holds only opaque-named images (+ reference pairs), the rubric and an
// output template: no seeds, strata, sets, hours, scores or file history. The unblinding key is written
// to <run>/judge-key.json, OUTSIDE the pack: never give it to the judge.
// --judge external sends images to another provider's model: it requires --consent (the user's explicit yes).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "../entrypoint.mjs";
import { loadConfig } from "./lib/capture.mjs";
import { makeBlindPack } from "./lib/record.mjs";

// The CLI runs only as the process entry: an import (the post-update smoke-import gate) runs nothing.
async function main() {
  const A = {};
  for (let i = 2; i < process.argv.length; i++)
    if (process.argv[i].startsWith("--")) A[process.argv[i].slice(2)] = process.argv[i + 1];
  if (!A.config || !A.run || !["subagent", "external"].includes(A.judge)) {
    console.error(
      "usage: node judge-pack.mjs --config postcard.config.json --run <label> --judge subagent|external [--consent '...'] [--anchors anchors.json]",
    );
    process.exit(2);
  }
  if (A.judge === "external" && !A.consent) {
    console.error(
      'refused: an external judge receives the game\'s images. Ask the user first and pass --consent "<who agreed, when>".',
    );
    process.exit(3);
  }
  const cfg = loadConfig(A.config);
  const runDir = path.join(cfg.outDir, A.run);
  const records = fs
    .readdirSync(path.join(runDir, "records"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(runDir, "records", f), "utf8")));
  const anchors = A.anchors
    ? JSON.parse(fs.readFileSync(A.anchors, "utf8")).map((a) => ({
        ...a,
        image: path.resolve(path.dirname(A.anchors), a.image),
      }))
    : [];
  const refFor = (r) => {
    const ref = cfg.references?.byStratum?.[r.stratum] ?? cfg.references?.default ?? null;
    return ref ? path.resolve(cfg.configDir, ref) : null;
  };
  const pack = makeBlindPack({
    records: records.map((r) => ({ ...r, image: path.join(runDir, r.image) })),
    anchors,
    refFor,
  });
  const out = path.join(runDir, "judge-pack");
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const items = [];
  for (const e of pack.entries) {
    fs.copyFileSync(e.image, path.join(out, `${e.opaque}${path.extname(e.image)}`));
    const item = { id: e.opaque, image: `${e.opaque}${path.extname(e.image)}` };
    if (e.ref && fs.existsSync(e.ref)) {
      fs.copyFileSync(e.ref, path.join(out, `${e.opaque}-ref${path.extname(e.ref)}`));
      item.reference = `${e.opaque}-ref${path.extname(e.ref)}`;
    }
    items.push(item);
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const rubric = fs.readFileSync(
    (A.rubric ?? cfg.rubric)
      ? path.resolve(cfg.configDir, A.rubric ?? cfg.rubric)
      : path.join(here, "../../agent-extensions/postcard-sampler/rubric.md"),
    "utf8",
  );
  fs.writeFileSync(path.join(out, "items.json"), JSON.stringify(items, null, 2));
  fs.writeFileSync(
    path.join(out, "prompt.md"),
    `${rubric}\n\n## Your task\n\nScore every item in items.json. Open each image (and its reference, when listed) yourself. ` +
      "Score each on its own; do not compare items to each other. Write ONLY a JSON object to scores.json in this folder:\n\n" +
      '```json\n{ "<id>": { "score": 0-10, "items": { "<checklist item>": 0|1|2 }, "notes": "the most visible problem, in one line" } }\n```\n',
  );
  fs.writeFileSync(
    path.join(runDir, "judge-key.json"),
    JSON.stringify(
      {
        judge: A.judge,
        consent: A.consent ?? null,
        createdAt: new Date().toISOString(),
        salt: pack.salt,
        key: pack.key,
      },
      null,
      2,
    ),
  );
  console.log(
    `blind pack: ${out} (${items.length} items, ${anchors.length} calibration anchors mixed in)`,
  );
  console.log(`key (keep away from the judge): ${path.join(runDir, "judge-key.json")}`);
  console.log(
    A.judge === "subagent"
      ? `Next: spawn a FRESH subagent that did not build or tune this scene. Give it only: "Read ${path.join(out, "prompt.md")} and follow it." Then: node judge-ingest.mjs --config ... --run ${A.run} --judge-id <name>`
      : "Next: run the external model read-only with the pack folder as its only input (see SKILL.md), then judge-ingest.mjs.",
  );
}

if (isEntrypoint(import.meta.url)) await main();
