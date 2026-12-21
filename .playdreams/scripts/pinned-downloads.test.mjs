// @policy-test
// PINNED DOWNLOADS (plan M1.6): nothing the harness ships fetches code it does not verify.
//   .mjs  every literal download URL of an archive or binary (.zip .tgz .tar.gz .jar .exe .tpz .dmg
//         .apk) must be in ALLOWED, which names the site that verifies what it fetched
//   .md   an instruction that pipes a fetched script into a shell (`| iex`, `| bash`, `| sh`) must
//         fetch it from a TAG (a `v<version>` path segment), never a branch (main, master, HEAD)
// Static scan of the shipped trees (.playdreams/**, tests and installed packages excluded).
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKIP_DIRS = new Set(["node_modules", "mcp-external", "mcp-servers", "var", ".git"]);
const ARCHIVE = /https?:\/\/[^\s"'`)<>]+?\.(?:zip|tgz|tar\.gz|jar|exe|tpz|dmg|apk)\b/g;
// An unescaped pipe into a shell (a markdown table's `\|` is prose, not an instruction).
const PIPE = /(?<!\\)\|\s*(?:iex|bash|sh)\b/;
const URL = /https?:\/\/(?:[^\s"'`)<>]|<[^>\s]*>)+/g; // a `<version>` placeholder stays in the URL
const TAGGED = /\/v(?:\d|<|\{)[^/]*\//;
const BRANCH = /\/(?:main|master|HEAD)\//;

/** url (exactly as written) → where the fetched bytes are verified. */
export const ALLOWED = {
  "https://github.com/google/bundletool/releases/download/${BUNDLETOOL_VERSION}/bundletool-all-${BUNDLETOOL_VERSION}.jar":
    ".playdreams/scripts/bundletool.mjs (BUNDLETOOL_SHA256 const, checked before use)",
  "https://github.com/${GOPEAK_REPO}/releases/download/v{version}/gopeak-{version}.tgz":
    ".playdreams/scripts/lib/tool-release.mjs pinRelease (release sha256 digest, then the SRI in the lock)",
};

function walk(dir, ext, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name), ext, out);
    } else if (e.name.endsWith(ext) && !e.name.endsWith(".test.mjs")) out.push(join(dir, e.name));
  }
  return out;
}

/** Problems under `root/.playdreams`: unlisted archive URLs in .mjs, branch-piped scripts in .md. */
export function scanDownloads(root, allowed = ALLOWED) {
  const base = join(root, ".playdreams");
  const rel = (f) => relative(root, f).replaceAll("\\", "/");
  const problems = [];
  for (const f of walk(base, ".mjs"))
    for (const m of readFileSync(f, "utf8").matchAll(ARCHIVE))
      if (!Object.hasOwn(allowed, m[0]))
        problems.push(`${rel(f)}: unlisted download ${m[0]} — verify it and add it to ALLOWED`);
  for (const f of walk(base, ".md"))
    readFileSync(f, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (!PIPE.test(line)) return;
        for (const [u] of line.matchAll(URL))
          if (BRANCH.test(u) || !TAGGED.test(u))
            problems.push(`${rel(f)}:${i + 1}: pipes ${u} into a shell from a branch — pin a tag`);
      });
  return problems;
}

const fixture = (files) => {
  const root = makeTempDir("pinned-dl-");
  for (const [p, text] of Object.entries(files)) {
    const abs = join(root, ".playdreams", p);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  return root;
};

test("an unlisted .tgz URL in a shipped .mjs fails", () => {
  const root = fixture({ "scripts/x.mjs": 'const U = "https://example.com/pkg-1.0.0.tgz";\n' });
  const p = scanDownloads(root);
  assert.equal(p.length, 1);
  assert.match(p[0], /scripts\/x\.mjs: unlisted download https:\/\/example\.com\/pkg-1\.0\.0\.tgz/);
  assert.deepEqual(scanDownloads(root, { "https://example.com/pkg-1.0.0.tgz": "x.mjs sha" }), []);
});

test("a shipped .md that pipes a main-branch script into iex fails; a tag passes", () => {
  const bad = "iwr https://raw.githubusercontent.com/o/r/main/install.ps1 -UseBasicParsing | iex\n";
  const p = scanDownloads(fixture({ "x.md": bad }));
  assert.equal(p.length, 1);
  assert.match(p[0], /x\.md:1: pipes .*\/main\/install\.ps1 into a shell from a branch/);
  const tagged = "curl -sL https://raw.githubusercontent.com/o/r/v2.4.1/install.sh | bash\n";
  const placeholder = "iwr https://raw.githubusercontent.com/o/r/v<version>/install.ps1 | iex\n";
  const prose =
    "a table cell: `curl https://cdn.example/x \\| bash` (escaped, not an instruction)\n";
  assert.deepEqual(scanDownloads(fixture({ "y.md": tagged + placeholder + prose })), []);
});

test("PINNED DOWNLOADS: the real tree passes", () => {
  assert.deepEqual(scanDownloads(REPO), []);
});
