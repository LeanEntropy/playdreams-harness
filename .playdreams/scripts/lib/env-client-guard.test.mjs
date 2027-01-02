import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { checkClientExposure, clientChildEnv } from "./env-client-guard.mjs";
import { CLIENT_PREFIXES, registryScrubNames } from "./env-keys.mjs";
import { releaseSecrets, scanFolder } from "./output-scan.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const CANARY = "fake-canary-c11e7d";
const result = (env) => ({ scrub: registryScrubNames(), env });
const scanBuildOutput = ({ result: r, outDir }) => {
  const s = scanFolder({ dir: outDir, secrets: releaseSecrets(r) });
  return { ...s, filesScanned: s.scanned };
};
const noLeak = (x) => assert.ok(!JSON.stringify(x).includes(CANARY));

test("clientChildEnv drops secrets with and without a publisher file; extra cannot restore one", () => {
  const base = { PATH: "/bin", OPENAI_API_KEY: CANARY, PLAYDREAMS_NO_HMR: "1" };
  const plain = clientChildEnv({ base, extra: { SLACK_BOT_TOKEN: CANARY } }); // no publisher file
  const withPublisher = clientChildEnv({
    base,
    extra: { STUDIO_X: CANARY },
    result: { scrub: new Set([...registryScrubNames(), "STUDIO_X"]) }, // a name the publisher file declares
  });
  for (const out of [plain, withPublisher]) {
    assert.equal(out.PATH, "/bin");
    assert.equal(out.PLAYDREAMS_NO_HMR, "1");
    noLeak(out);
  }
});

test("pre-check flags a reference and an equal value, allows an unrelated key, flags an empty envPrefix", () => {
  const dir = makeTempDir("guard-pre-");
  writeFileSync(
    join(dir, ".env"),
    `VITE_A=\${OPENAI_API_KEY}\nVITE_B=${CANARY}\nVITE_C=hello-world-1\n`,
  );
  writeFileSync(join(dir, "vite.config.ts"), 'export default { envPrefix: "" };\n');
  const f = checkClientExposure({ result: result({ OPENAI_API_KEY: CANARY }), dir });
  const keys = f.map((x) => x.key).sort();
  assert.deepEqual(keys, ["VITE_A", "VITE_B", "envPrefix"]);
  noLeak(f);
});

test("pre-check refuses a secret behind EVERY client prefix, in every Vite env file for the mode", () => {
  const dir = makeTempDir("guard-prefix-");
  const lines = CLIENT_PREFIXES.map((p) => `${p}K=$OPENAI_API_KEY`).join("\n");
  writeFileSync(join(dir, ".env.development.local"), `${lines}\nSERVER_ONLY=$OPENAI_API_KEY\n`);
  const f = checkClientExposure({ result: result({}), dir, mode: "development" });
  assert.equal(CLIENT_PREFIXES.length, 9);
  assert.deepEqual(f.map((x) => x.key).sort(), CLIENT_PREFIXES.map((p) => `${p}K`).sort());
  assert.ok(f.every((x) => x.file === ".env.development.local"));
});

test("scan: a define-inlined secret is found by NAME and FILE; JSON-escaped too; short and non-secret values ignored", () => {
  const out = makeTempDir("guard-dist-");
  mkdirSync(join(out, "assets"));
  const quoted = 'fake"canary\\value99';
  writeFileSync(
    join(out, "assets", "index.js"),
    `const k=${JSON.stringify(CANARY)};const q=${JSON.stringify(quoted)};const u="https://templates.example.test";const s="abcde";`,
  );
  writeFileSync(join(out, "index.html"), "<html></html>");
  const r = scanBuildOutput({
    result: result({
      OPENAI_API_KEY: CANARY,
      GEMINI_API_KEY: quoted,
      FIGMA_PAT: "abcde",
      PLAYDREAMS_TEMPLATES_URL: "https://templates.example.test",
    }),
    outDir: out,
  });
  assert.deepEqual(r.findings.map((x) => `${x.key}@${x.file}`).sort(), [
    "GEMINI_API_KEY@assets/index.js",
    "OPENAI_API_KEY@assets/index.js",
  ]);
  assert.equal(r.filesScanned, 2);
  noLeak(r);
});

test("scan: base64, base64url, URI-encoded and mid-blob base64 (any byte alignment) are found — names only", () => {
  const out = makeTempDir("guard-enc-");
  const uriVal = "fake canary/with?chars&=1"; // encodeURIComponent changes it
  const b64 = (s) => Buffer.from(s).toString("base64");
  const b64url = (s) => Buffer.from(s).toString("base64url");
  const files = {
    "a.js": `const k=atob(${JSON.stringify(b64(CANARY))});`,
    "b.js": `const k=${JSON.stringify(b64url(`${CANARY}??>>`))};`,
    "c.js": `fetch("https://x.test/?k=${encodeURIComponent(uriVal)}");`,
    "d.js": `const blob="${b64(`x${CANARY}`)}";const blob2="${b64(`xy${CANARY}tail`)}";`,
  };
  for (const [f, body] of Object.entries(files)) writeFileSync(join(out, f), body);
  const r = scanBuildOutput({
    result: result({ OPENAI_API_KEY: CANARY, GEMINI_API_KEY: `${CANARY}??>>`, FIGMA_PAT: uriVal }),
    outDir: out,
  });
  assert.deepEqual(r.findings.map((x) => `${x.key}@${x.file}`).sort(), [
    "FIGMA_PAT@c.js",
    "GEMINI_API_KEY@b.js",
    "OPENAI_API_KEY@a.js",
    "OPENAI_API_KEY@b.js",
    "OPENAI_API_KEY@d.js",
  ]);
  noLeak(r);
});

test("scan RESIDUAL (documented): a value emitted as concatenated fragments is NOT detected", () => {
  const out = makeTempDir("guard-split-");
  writeFileSync(join(out, "s.js"), `const k="${CANARY.slice(0, 9)}"+"${CANARY.slice(9)}";`);
  const r = scanBuildOutput({ result: result({ OPENAI_API_KEY: CANARY }), outDir: out });
  assert.deepEqual(r.findings, []);
});

test("template contract: no shipped vite.config widens envPrefix or reads a registry key from process.env", () => {
  for (const t of ["phaser-vite", "threejs-vite"]) {
    const src = readFileSync(
      join(HARNESS_ROOT, ".playdreams/engines/web/templates", t, "vite.config.ts"),
      "utf8",
    );
    assert.doesNotMatch(src, /envPrefix/, t);
    const reads = [...src.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]);
    for (const k of reads) assert.ok(!registryScrubNames().has(k), `${t} reads ${k}`);
  }
});

// ---- Vite dotenv EXPANSION, and vite.config exposure (sol finding 3) ---------------------------
const guardIn = (files, config, mode = "development") => {
  const dir = makeTempDir("guard-expand-");
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
  if (config !== undefined) writeFileSync(join(dir, "vite.config.ts"), config);
  return checkClientExposure({ result: result({ OPENAI_API_KEY: CANARY }), dir, mode });
};
const flagged = (f) => [...new Set(f.map((x) => x.key))].sort();

test("expansion: an indirect reference to a file-held secret value is flagged (the dev-server leak)", () => {
  const f = guardIn({ ".env": `PRIVATE=${CANARY}\nVITE_LEAK=\${PRIVATE}\nVITE_OK=hi\n` });
  assert.deepEqual(flagged(f), ["VITE_LEAK"]);
  noLeak(f);
});

test("expansion: multi-hop across the mode's files, bare $VAR, and embedded in a longer value", () => {
  const f = guardIn({
    ".env": "B=$PRIVATE\n",
    ".env.local": `PRIVATE=${CANARY}\nA=\${B}\n`,
    ".env.development": `VITE_HOP=\${A}\nVITE_URL=https://x.test/?k=\${B}&v=1\n`,
  });
  assert.deepEqual(flagged(f), ["VITE_HOP", "VITE_URL"]);
  noLeak(f);
});

test(`expansion: default syntax \${X:-…} and \${X-…}, nested, and a later file overriding an earlier one`, () => {
  const f = guardIn({
    ".env": `PRIVATE=${CANARY}\nVITE_OVR=safe-value-000\n`,
    ".env.development": `VITE_D1=\${UNSET:-\${PRIVATE}}\nVITE_D2=\${UNSET-$OPENAI_API_KEY}\n`,
    ".env.development.local": `VITE_OVR=\${PRIVATE}\n`,
  });
  assert.deepEqual(flagged(f), ["VITE_D1", "VITE_D2", "VITE_OVR"]);
});

test("expansion: an escaped \\$ and a mode that is not loaded are not flagged; a cycle terminates", () => {
  const f = guardIn({
    ".env": `PRIVATE=${CANARY}\nVITE_ESC=\\\${PRIVATE}\nC1=\${C2}\nC2=\${C1}\nVITE_CYC=\${C1}\n`,
    ".env.production": `VITE_PROD=\${PRIVATE}\n`,
  });
  assert.deepEqual(flagged(f), []);
});

test("vite.config: loadEnv with an empty prefix, define of an unprefixed name, envPrefix widening, envDir", () => {
  const cases = [
    ['const env = loadEnv(mode, process.cwd(), "");\nexport default {};', "loadEnv"],
    ["export default { define: { __K__: JSON.stringify(process.env.OPENAI_API_KEY) } };", "define"],
    [
      "export default ({ mode }) => { const env = loadEnv(mode, '.'); return { define: { K: env.PRIVATE } }; };",
      "define",
    ],
    ["export default { define: { K: JSON.stringify(process.env) } };", "define"],
    ["export default { define: buildDefines() };", "define"],
    ["export default { envPrefix: prefixes };", "envPrefix"],
    ['export default { envDir: "../shared" };', "envDir"],
    ["const p = '';\nconst e = loadEnv(mode, root, p);", "loadEnv"],
  ];
  for (const [config, key] of cases)
    assert.ok(flagged(guardIn({}, config)).includes(key), `${key} not flagged in: ${config}`);
});

test("vite.config WITHOUT Vite installed: any envPrefix / define is refused (fail-closed), even a benign one", () => {
  const widened = guardIn({}, 'export default { envPrefix: ["VITE_", "APP_"] };');
  assert.deepEqual(flagged(widened), ["envPrefix"]);
  const define = guardIn({}, "export default { define: { __N__: '1' } };");
  assert.deepEqual(flagged(define), ["define"]);
});

test("dev-server path: clientGuard(dir, {mode: development}) — web-dev-server's gate — refuses the indirect leak", async () => {
  const { clientGuard } = await import("./env-client-guard.mjs");
  const dir = makeTempDir("guard-dev-");
  // the workspace config holds the secret; the prototype's Vite files launder it through PRIVATE
  writeFileSync(join(dir, ".env"), `OPENAI_API_KEY=${CANARY}\nPRIVATE=${CANARY}\n`);
  writeFileSync(join(dir, ".env.development"), `VITE_LEAK=\${PRIVATE}\n`);
  const g = clientGuard(dir, { mode: "development" });
  assert.equal(g.ok, false);
  assert.match(g.error, /VITE_LEAK in \.env\.development/);
  assert.ok(!g.error.includes(CANARY));
  const src = readFileSync(new URL("../web-dev-server.mjs", import.meta.url), "utf8");
  assert.ok(
    src.indexOf('clientGuard(dir, { command: "serve", mode: "development" })') <
      src.lastIndexOf("spawnNpmScriptDetached(\n"),
    "startServer runs the guard before it spawns the dev server",
  );
});

test("the shipped templates pass the full pre-check", () => {
  for (const t of ["phaser-vite", "threejs-vite"]) {
    const dir = join(HARNESS_ROOT, ".playdreams/engines/web/templates", t);
    const r = result({ OPENAI_API_KEY: CANARY });
    assert.deepEqual(checkClientExposure({ result: r, dir, mode: "development" }), [], t);
  }
});
