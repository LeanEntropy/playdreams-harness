// tool-currency CLI: status lists each used tool with its label and verdict; plan prints the exact
// recommended version, the guided steps, the official URL and the responsibility line; a Git/file:
// reference gets no offer; dismiss and snooze write the prefs.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { main, planText, RESPONSIBILITY } from "./tool-currency.mjs";
import { readPrefs } from "./tool-currency-alerts.mjs";

const NOW = Date.parse("2026-11-06T12:00:00Z");
const put = (root, rel, data) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
};
const run = (args, root) => {
  const out = [];
  const code = main(args, { root, print: (s) => out.push(s), now: NOW });
  return { code, text: out.join("\n") };
};

function webProject() {
  const root = makeTempDir("tool-cli-");
  put(root, ".playdreams/config.json", { engine: "web", gameDir: "game" });
  put(root, "game/package.json", { devDependencies: { vite: "^8.1.3" } });
  put(root, "game/node_modules/vite/package.json", { name: "vite", version: "8.1.3" });
  put(root, ".playdreams/var/state/tool-latest.json", {
    tools: {
      vite: {
        versions: [
          { version: "8.3.7", publishedAt: new Date(NOW - 2 * 86_400_000).toISOString() },
          { version: "8.3.6", publishedAt: "2026-10-01T00:00:00Z" },
        ],
      },
    },
  });
  return root;
}

test("status: one row per tool with label and verdict", () => {
  const { code, text } = run(["status"], webProject());
  assert.equal(code, 0);
  assert.match(text, /^\[tools\] engine web, targets -, lane production$/m);
  assert.match(text, /^vite@game\s+8\.1\.3\s+resolved\s+outdated → 8\.3\.6 \(unverified\)$/m);
  const json = JSON.parse(run(["status", "--json"], webProject()).text);
  assert.equal(json.items[0].status, "outdated");
});

test("plan: the exact version past the release age, guided steps, URL, responsibility line", async () => {
  const doc = {
    versions: {
      "8.3.7": { dist: { integrity: "sha512-x" } },
      "8.3.6": { dist: { integrity: "sha512-y" } },
    },
    time: {
      "8.3.7": new Date(NOW - 2 * 86_400_000).toISOString(),
      "8.3.6": "2026-10-01T00:00:00Z",
    },
  };
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    return { ok: true, status: 200, json: async () => doc };
  };
  const out = [];
  const code = await main(["plan", "vite"], {
    root: webProject(),
    print: (s) => out.push(s),
    now: NOW,
    fetchFn,
  });
  const text = out.join("\n");
  assert.equal(code, 0);
  assert.deepEqual(
    urls,
    ["https://registry.npmjs.org/vite"],
    "the registry document, never npm view",
  );
  assert.match(text, /recommended: 8\.3\.6 exactly, published 2026-10-01/);
  assert.match(text, /exact:\s+vite@8\.3\.6 \(from 8\.1\.3\)/);
  assert.match(text, /integrity:\s+sha512-y/);
  assert.match(text, /tool-currency\.mjs apply vite-8\.3\.6-[0-9a-f]{6}/);
  assert.doesNotMatch(text, /8\.3\.7/, "a 2-day-old release is not recommended");
  assert.match(text, /In game, run: npm install vite@8\.3\.6 --save-exact/);
  assert.match(text, /official:\s+https:\/\/www\.npmjs\.com\/package\/vite/);
  assert.ok(text.trimEnd().endsWith(RESPONSIBILITY));
  assert.equal(
    RESPONSIBILITY,
    "This changes a tool in your project or on your machine. The harness recommends; you decide.",
  );
});

test("plan: a Git / file: UPM reference gets no offer; an unknown id fails", () => {
  const root = makeTempDir("tool-cli-unity-");
  put(root, ".playdreams/config.json", { engine: "unity", gameDir: "." });
  put(root, "Packages/manifest.json", {
    dependencies: {
      "com.ivanmurzak.unity.mcp": "https://github.com/IvanMurzak/Unity-MCP.git#1.7.0",
    },
  });
  const p = run(["plan", "unity-plugin"], root);
  assert.equal(p.code, 0);
  assert.match(p.text, /status:\s+no offer/);
  assert.doesNotMatch(p.text, /steps:/);
  assert.match(run(["status"], root).text, /unity-plugin\s+ref https:.*no offer/);
  assert.equal(run(["plan", "nope"], root).code, 3, "absent");
  assert.equal(run(["dismiss", "nope"], root).code, 3);
  assert.equal(run(["plan"], root).code, 1);
  assert.equal(run(["frobnicate", "x"], root).code, 1);
});

test("dismiss and snooze write the prefs file", () => {
  const root = webProject();
  assert.equal(run(["dismiss", "vite"], root).code, 0);
  assert.ok(readPrefs(root).dismissed["vite@game"].fingerprint);
  assert.match(run(["snooze", "vite", "--days", "3"], root).text, /for 3 day\(s\)/);
  assert.match(run(["snooze", "vite", "--days", "99"], root).text, /for 7 day\(s\)/);
});

test("plan unity-plugin: plugin already newest, CLI off its major -> names the CLI half", () => {
  const item = (o) => ({
    status: "unsupported",
    reasons: [],
    label: "declared",
    source: "x",
    ...o,
  });
  const snap = {
    os: "windows",
    items: [
      item({
        id: "unity-plugin",
        key: "unity-plugin",
        name: "Unity MCP plugin",
        installed: "1.7.1",
      }),
      item({
        id: "unity-mcp-cli",
        key: "unity-mcp-cli",
        installed: "0.91.0",
        recommended: "1.6.0",
      }),
    ],
  };
  const t = planText("/nonexistent", snap, "unity-plugin").text;
  assert.match(t, /joint: .*0\.91\.0 → 1\.6\.0.*tool-currency\.mjs plan unity-mcp-cli/);
  snap.items[1].recommended = "0.92.0";
  assert.doesNotMatch(planText("/nonexistent", snap, "unity-plugin").text, /joint:/);
});
