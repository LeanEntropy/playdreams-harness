// art-gen's flag surface. PARITY: every flag jen-generate-cli's parser accepts is accepted by
// art-gen under the same name (read off the CLI's own switch, so a new CLI flag fails this until
// art-gen takes it). DOCS: the flag reference in _art-studio.md names exactly the parser's flags
// and subcommands, no more and no fewer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseArgs } from "./art-gen.mjs";
import { FLAGS, parseFlags, READ_FLAGS, SUBCOMMANDS, TAKE_QUOTE_FLAGS } from "./art-gen-args.mjs";
import { repoRoot } from "./paths.mjs";

const ROOT = repoRoot(import.meta.url);
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

test("art-gen accepts every jen-generate-cli flag under the same name", () => {
  const src = read(".playdreams/scripts/jen-generate-cli.mjs");
  const cliFlags = [...src.matchAll(/case "--([a-z-]+)"/g)].map((m) => m[1]);
  assert.ok(cliFlags.length >= 20, `read ${cliFlags.length} CLI flags`);
  const missing = cliFlags.filter((f) => !FLAGS[f]);
  assert.deepEqual(missing, [], "art-gen must take these jen-generate-cli flags");
  for (const f of cliFlags) assert.equal(FLAGS[f].scope, "cli", f);
});

test("parseFlags: values, switches, repeatable refs/layers, and refusals", () => {
  const o = parseFlags(
    [
      "--prompt",
      "p",
      "--ref",
      "style:a.png",
      "--ref=pose:b.png",
      "--probe",
      "--seed",
      "3",
      "--layer",
      "cat:a cat",
    ],
    FLAGS,
  );
  assert.deepEqual(o.refs, [
    { role: "style", path: "a.png" },
    { role: "pose", path: "b.png" },
  ]);
  assert.equal(o.probe, true);
  assert.equal(o.seed, 3);
  assert.deepEqual(o.layers, [{ name: "cat", prompt: "a cat" }]);
  for (const bad of [
    ["--nope", "x"],
    ["--ref", "hat:a.png"],
    ["--quality", "maxx"],
    ["--seed", "x"],
    ["--layer", "Bad Name:x"],
    ["--prompt"],
  ])
    assert.throws(() => parseFlags(bad, FLAGS), Error, bad.join(" "));
  assert.equal(parseArgs(["generate", "--transparency"]).args.background, "transparent");
  assert.equal(parseArgs(["generate", "--approve-cost"]).args.approveCost, undefined, "inert");
  assert.ok(parseArgs(["images", "--prompt", "x"]).error, "read commands take only their filters");
});

/** The doc's flag reference: rows "| `generate` |" and "| `--flag ...` |" between the markers. */
function docTable() {
  const doc = read(".playdreams/agent-extensions/_art-studio.md");
  const block = doc.split("<!-- art-gen-flags -->")[1]?.split("<!-- /art-gen-flags -->")[0] ?? "";
  const cells = [...block.matchAll(/^\|\s*`([^`]+)`/gm)].map((m) => m[1].split(/\s/)[0]);
  return {
    subcommands: cells.filter((c) => !c.startsWith("--")),
    flags: cells.filter((c) => c.startsWith("--")).map((c) => c.slice(2)),
  };
}

test("_art-studio.md's flag reference names exactly the parser's subcommands and flags", () => {
  const { subcommands, flags } = docTable();
  assert.deepEqual([...subcommands].sort(), Object.keys(SUBCOMMANDS).sort());
  const real = new Set([
    ...Object.keys(FLAGS),
    ...Object.keys(TAKE_QUOTE_FLAGS),
    ...Object.values(READ_FLAGS).flatMap((t) => Object.keys(t)),
  ]);
  const documented = new Set(flags);
  assert.deepEqual(
    [...real].filter((f) => !documented.has(f)),
    [],
    "undocumented flags",
  );
  assert.deepEqual(
    [...documented].filter((f) => !real.has(f)),
    [],
    "documented flags that do not exist",
  );
});
