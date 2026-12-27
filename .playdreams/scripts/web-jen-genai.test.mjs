// The GenAI command the web Jen's own instructions give, run as written: the hooks let it through,
// and art-gen sends exactly one priced call to a (stubbed) provider.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide as secretGuard } from "../hooks/block-secret-reads.mjs";
import { dispatch } from "../hooks/pretool-dispatch.mjs";
import { run } from "./art-gen.mjs";
import { discPng, JEN } from "./lib/art-gen-job-testkit.mjs";
import { realCliRig } from "./lib/art-gen-real-cli-testkit.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";

const WEB = join(HARNESS_ROOT, ".playdreams/engines/web");
const read = (rel) => readFileSync(join(WEB, rel), "utf8").replaceAll("\r\n", "\n");
const AGENT = read("personas/jen/agent.md");

/** The commands of every fenced block, continuation lines joined and placeholders filled in. */
const commands = [...AGENT.matchAll(/```\n([\s\S]*?)```/g)]
  .flatMap((m) => m[1].replaceAll("\\\n", " ").split("\n"))
  .map((l) => l.replace(/\s+/g, " ").trim())
  .filter(Boolean)
  .map((l) =>
    l
      .replaceAll("<id>", "demo")
      .replaceAll("<name>", "crate")
      .replace(/<[^>]*>/g, "a crate"),
  );
const argvOf = (cmd) => [...cmd.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]).slice(2);
const shell = (command) => ({ tool_name: "Bash", tool_input: { command }, cwd: HARNESS_ROOT });

test("every documented command passes the hooks", () => {
  assert.ok(commands.length >= 2, "the budget check and the generation");
  for (const c of commands) {
    const d = dispatch(shell(c));
    assert.equal(d.block, false, `${c}\n${d.message ?? ""}`);
    assert.equal(secretGuard(shell(c)).block, false, c);
  }
});

test("the documented generation reaches the provider once, at a known price", async () => {
  const cmd = commands.find((c) => / generate /.test(c));
  assert.ok(cmd, "the agent file documents art-gen.mjs generate");
  assert.match(cmd, /^node \.playdreams\/scripts\/art-gen\.mjs generate /);
  const { r, sent } = realCliRig(discPng());
  const out = await run(argvOf(cmd), { env: JEN, ...r.deps() });
  assert.equal(out.code, 0, JSON.stringify(out.out));
  assert.deepEqual(sent(), ["https://api.openai.com/v1/images/generations"]);
  const charged = readEvents(r.studio.root).filter((e) => e.kind === "charged");
  assert.equal(charged.length, 1);
  assert.ok(charged[0].usd > 0 && charged[0].usd < 0.02, String(charged[0].usd));
});

test("no web file names the retired model or the generator the hook refuses", () => {
  for (const f of [
    "CLAUDE.md",
    "commands/jen.md",
    "agent-extensions/_web-prototype-flow.md",
    "personas/jen/agent.md",
  ])
    assert.doesNotMatch(read(f), /gpt-image-1\.5|jen-generate-cli/, f);
});
