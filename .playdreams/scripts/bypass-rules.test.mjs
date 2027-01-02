import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  bypassObservation,
  detectBypass,
  detectStudioBypass,
  modelIn,
  SCRIPT_MAX_BYTES,
} from "./bypass-rules.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const RC_FLUX = `const r = await fetch("https://api.runcomfy.net/prod/v1/models/blackforestlabs/flux-3/image-edit", {
  method: "POST", headers: { Authorization: \`Bearer \${process.env.RUNCOMFY_API_KEY}\` } });`;

function project() {
  const dir = makeTempDir("pd-bypass-");
  writeFileSync(join(dir, "rc_flux.mjs"), RC_FLUX);
  writeFileSync(join(dir, "build.mjs"), "console.log('no network here');\n");
  writeFileSync(
    join(dir, "sdk.py"),
    "from openai import OpenAI\nclient.images.generate(model='gpt-image-1')\n",
  );
  mkdirSync(join(dir, ".playdreams", "scripts"), { recursive: true });
  writeFileSync(join(dir, ".playdreams", "scripts", "jen-generate.mjs"), RC_FLUX);
  return dir;
}

test("a project-local script calling a paid host is a script bypass, with its model", () => {
  const cwd = project();
  assert.deepEqual(detectBypass("node rc_flux.mjs --out a.png", { cwd }), [
    { provider: "runcomfy", via: "script", model: "blackforestlabs/flux-3/image-edit" },
  ]);
});

test("an SDK import in a python script is detected without a host", () => {
  const cwd = project();
  assert.deepEqual(detectBypass("python sdk.py", { cwd }), [
    { provider: "openai", via: "script", model: "gpt-image-1" },
  ]);
});

test("curl and Invoke-RestMethod to a paid host are shell bypasses", () => {
  const curl = detectBypass('curl -s -X POST "https://api.openai.com/v1/images/generations"');
  assert.deepEqual(curl, [{ provider: "openai", via: "shell", model: "" }]);
  const ps = detectBypass("Invoke-RestMethod -Uri https://api.elevenlabs.io/v1/text-to-speech/x");
  assert.equal(ps[0].provider, "elevenlabs");
  const inline = detectBypass(`node -e "fetch('https://queue.fal.run/fal-ai/flux')"`);
  assert.equal(inline[0].provider, "fal");
});

test("harness scripts, plain commands and reads that merely mention a host are not bypasses", () => {
  const cwd = project();
  for (const cmd of [
    "node .playdreams/scripts/jen-generate.mjs --prompt x",
    "node build.mjs",
    "ls -la",
    "grep -rn runcomfy.net .",
    "cat rc_flux.mjs",
    "git log --oneline",
    "node missing.mjs",
    "curl https://example.com/nofal.ai",
  ])
    assert.deepEqual(detectBypass(cmd, { cwd }), [], cmd);
});

test("a script over the size cap is not read", () => {
  const cwd = makeTempDir("pd-bypass-big-");
  writeFileSync(join(cwd, "big.mjs"), `${"//".repeat(SCRIPT_MAX_BYTES)}\n${RC_FLUX}`);
  assert.deepEqual(detectBypass("node big.mjs", { cwd }), []);
});

test("chained commands dedupe to one hit per provider/route/model", () => {
  const cwd = project();
  const hits = detectBypass("node rc_flux.mjs && node rc_flux.mjs; node build.mjs", { cwd });
  assert.equal(hits.length, 1);
});

test("the observation names provider, route and model — never the command", () => {
  const obs = bypassObservation({ provider: "runcomfy", via: "script", model: "flux-2/dev" });
  assert.match(obs, /runcomfy/);
  assert.match(obs, /flux-2\/dev/);
  assert.doesNotMatch(obs, /rc_flux|node /);
  assert.equal(modelIn("no model here"), "");
});

// Only a hint: the cap itself is generator-spend.mjs. The honest shortcut is answered early, and
// nothing that merely mentions it is blocked.
test("a `node -e` line that calls the generator is hinted at; mentions of one are not", () => {
  const GEN = "./.playdreams/scripts/jen-generate.mjs";
  const CALL = `node -e "import('${GEN}').then(m=>m.generate({prompt:'x'}))"`;
  for (const cmd of [
    CALL,
    `cd game && ${CALL}`,
    `node --input-type=module -e "import { generate } from '${GEN}'; await generate({})"`,
    `node -e "import('./.playdreams/scripts/jen-generate-cli.mjs').then(m => m.runBatch([]))"`,
  ])
    assert.deepEqual(detectStudioBypass(cmd), ["inline-import"], cmd);
  for (const cmd of [
    `node -e "import('./.playdreams/scripts/jen-config.mjs').then(m=>console.log(m.loadJenConfig('.').secretsPresent))"`,
    `node -e "import('${GEN}').then(m=>console.log(m.desloppify('a dragon')))"`,
    `git commit -m "fix: ${CALL.replaceAll('"', "'")} is denied"`,
    `git commit -F - <<'EOF'\nfix: block it\n${CALL}\nEOF`,
    `cat > notes.md <<'EOF'\n${CALL}\nEOF`,
    `grep -n "generate(" ${GEN}`,
    `node .playdreams/scripts/art-gen.mjs generate --prompt "generate() from ${GEN}"`,
  ])
    assert.deepEqual(detectStudioBypass(cmd), [], cmd);
});

test("Tripo, Meshy and Suno are paid generation hosts, for a raw call and for a script", () => {
  const dir = makeTempDir("bypass-hosts-");
  for (const [provider, url] of [
    ["tripo", "https://api.tripo3d.ai/v2/openapi/task"],
    ["meshy", "https://api.meshy.ai/openapi/v2/text-to-3d"],
    ["suno", "https://api.sunoapi.org/api/v1/generate"],
    ["suno", "https://studio-api.prod.suno.com/api/generate/v2/"],
  ]) {
    assert.equal(detectBypass(`curl -X POST ${url}`)[0]?.provider, provider, url);
    writeFileSync(join(dir, "gen.mjs"), `await fetch("${url}", { method: "POST" });`);
    assert.equal(detectBypass("node gen.mjs", { cwd: dir })[0]?.provider, provider, url);
    rmSync(join(dir, "gen.mjs"));
  }
  assert.deepEqual(detectBypass("curl https://www.meshy.ai/settings/api"), []);
});
