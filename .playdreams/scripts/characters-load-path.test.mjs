// Node-floor safety: nothing the MCP server or the studio loads at startup may need a Node newer
// than the harness floor. Walks the static import graph (plus the plugin-style
// `import(new URL("x.mjs", base))` loads in project-tabs.mjs) and flags the newer-Node features.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");

const STATIC_RE = /(?:^|[\s;])(?:import|export)\s+(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']/g;
const URL_LOAD_RE = /import\(\s*new URL\(\s*["'`]([^"'`]+)["'`]\s*,\s*([\w.]+)\s*\)\s*\)/g;
const PLUGIN_BASE_RE = /new URL\(\s*`\.\.\/\$\{path\}\/`\s*,\s*import\.meta\.url\s*\)/;
const PLUGIN_PATH_RE = /\{\s*path:\s*"([^"]+)"\s*\}/g;
const RULES = [
  ["static node:sqlite import", /(?:from|import)\s*["']node:sqlite["']/],
  ["JSON import attribute", /\bwith\s*\{\s*type\s*:/],
  ["import.meta.main|dirname|filename", /import\.meta\.(?:main|dirname|filename)\b/],
  ["crypto.hash(", /\bcrypto\.hash\(/],
  [
    "import { hash } from node:crypto",
    /import\s*\{[^}]*\bhash\b[^}]*\}\s*from\s*["']node:crypto["']/,
  ],
];

const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

export function scanLoadPath(entries) {
  const seen = new Set();
  const findings = [];
  const queue = entries.map((e) => resolve(e));
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const src = stripComments(readFileSync(file, "utf8"));
    for (const [rule, re] of RULES) if (re.test(src)) findings.push(`${file}: ${rule}`);
    for (const [, spec] of src.matchAll(STATIC_RE)) {
      if (spec.startsWith(".") && /\.m?js$/.test(spec)) queue.push(resolve(dirname(file), spec));
    }
    const pluginDirs = PLUGIN_BASE_RE.test(src)
      ? [...src.matchAll(PLUGIN_PATH_RE)].map(([, p]) => resolve(dirname(file), "..", p))
      : [];
    for (const [, spec, base] of src.matchAll(URL_LOAD_RE)) {
      const targets =
        base === "import.meta.url"
          ? [resolve(dirname(file), spec)]
          : pluginDirs.map((dir) => join(dir, spec));
      if (!targets.length) findings.push(`${file}: unresolved plugin load ${spec}`);
      for (const t of targets) if (existsSync(t)) queue.push(t);
    }
  }
  return { modules: [...seen], findings };
}

test("nothing on the MCP / studio load path needs a newer Node", () => {
  const { modules, findings } = scanLoadPath([
    join(repo, ".playdreams/scripts/playdreams-mcp/action-registry.mjs"),
    join(repo, ".playdreams/scripts/project-tabs.mjs"),
  ]);
  const rel = (f) => relative(repo, f).replaceAll("\\", "/");
  const reached = modules.map(rel);
  // The scan really follows the dynamic plugin loads.
  assert.ok(reached.includes(".playdreams/studio-plugins/characters/plugin.mjs"));
  assert.ok(reached.includes(".playdreams/studio-plugins/characters/server/jobs.mjs"));
  // Jobs run on blender-run.mjs; the package's AppContainer runner is off the live path.
  assert.ok(reached.includes(".playdreams/scripts/characters-blender.mjs"));
  assert.ok(reached.includes(".playdreams/scripts/blender-run.mjs"));
  assert.deepEqual(
    reached.filter((f) => f.includes("/harness-patch/")),
    [],
  );
  assert.deepEqual(
    findings.map((f) => f.replace(repo, "").replaceAll("\\", "/")),
    [],
  );
});

test("negative control: a plugin-loaded module with a static sqlite import fails the scan", (t) => {
  const root = makeTempDir("pd-load-path-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "plugins/p/server"), { recursive: true });
  writeFileSync(
    join(root, "scripts/entry.mjs"),
    [
      'const plugins = [{ path: "plugins/p" }];',
      "for (const { path } of plugins) {",
      "  const base = new URL(`../$" + "{path}/`, import.meta.url);",
      '  await import(new URL("plugin.mjs", base));',
      "}",
    ].join("\n"),
  );
  writeFileSync(join(root, "plugins/p/plugin.mjs"), 'export * from "./server/db.mjs";\n');
  writeFileSync(
    join(root, "plugins/p/server/db.mjs"),
    'import { DatabaseSync } from "node:sqlite";\nimport s from "../s.json" with {type:"json"};\nexport { DatabaseSync, s };\n',
  );
  const { findings } = scanLoadPath([join(root, "scripts/entry.mjs")]);
  assert.equal(findings.length, 2);
  assert.match(findings[0], /db\.mjs: static node:sqlite import/);
  assert.match(findings[1], /db\.mjs: JSON import attribute/);
});
