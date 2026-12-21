// On a track engine (web) install() writes the TRACK's bytes for some seeds (.claude/commands/jen.md,
// .claude/settings.json, …). Those bytes are harness-owned: an update must recognise a previous
// release's track bytes as stock (refresh, no sidecar) and merge a customized copy against the
// track file's history, not the stock seed's. Before, every web update left jen.md and
// settings.json sidecars the user never caused.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent, install } from "./install-into.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

const JEN = ".claude/commands/jen.md";
const TRACK_JEN = ".playdreams/engines/web/commands/jen.md";
const j = (v) => `${JSON.stringify(v, null, 2)}\n`;
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const read = (root, rel) => readFileSync(join(root, rel), "utf8");

const STOCK_JEN = "# Jen (full harness)\n";
const trackJen = (v) => `# Jen (web track) v${v}\n\nline a\nline b\nline c\n`;

function source(root, v) {
  put(root, JEN, STOCK_JEN);
  put(root, TRACK_JEN, trackJen(v));
  put(
    root,
    ".playdreams/engines/web/track.json",
    j({ seeds: { [JEN]: "commands/jen.md" }, commands: ["jen.md"] }),
  );
  put(root, ".playdreams/engines/web/mcp.json", j({ mcpServers: {} }));
  put(
    root,
    ".playdreams/template-manifest.json",
    j({
      templateVersion: `9.${v}`,
      managed: {
        files: [JEN, ".playdreams/template-manifest.json"],
        directories: [".playdreams/engines/"],
      },
    }),
  );
  // gen-stock-hashes keys the track file's history; gen-seed-hashes only the stock seed's.
  put(
    root,
    ".playdreams/stock-hashes.json",
    j({ [TRACK_JEN]: [hashContent(trackJen(1)), hashContent(trackJen(2))] }),
  );
  put(root, ".playdreams/seed-hashes.json", j({ [JEN]: [hashContent(STOCK_JEN)] }));
}
const run = (src, tgt) =>
  install({ sourceRoot: src, targetRoot: tgt, engine: "web", gitTracked: () => [] });

function withUpdate(fn) {
  const s1 = makeTempDir("trk-s1-");
  const s2 = makeTempDir("trk-s2-");
  const tgt = makeTempDir("trk-t-");
  try {
    source(s1, 1);
    source(s2, 2);
    put(tgt, ".playdreams/config.json", j({ engine: "web" }));
    run(s1, tgt);
    assert.equal(read(tgt, JEN), trackJen(1), "the track's bytes were installed");
    fn(s2, tgt);
  } finally {
    for (const d of [s1, s2, tgt]) rmSync(d, { recursive: true, force: true });
  }
}

test("an untouched track seed from an older release (no base record) is refreshed — no sidecar", () => {
  withUpdate((s2, tgt) => {
    rmSync(join(tgt, ".playdreams/install-base"), { recursive: true, force: true }); // a pre-record install
    const report = run(s2, tgt);
    assert.equal(read(tgt, JEN), trackJen(2));
    assert.equal(existsSync(join(tgt, `${JEN}.harness-new`)), false, "no sidecar");
    assert.ok(!report.customized.includes(JEN), report.customized.join(","));
  });
});

// The v1.180 web case: no base record, so the base comes from the SOURCE repo at the project's
// recorded commit — it must be read at the track file's path, not the stock seed's.
test("a customized track seed (pre-record install) merges against the TRACK file's base — no sidecar", () => {
  const src = makeTempDir("trk-src-");
  const tgt = makeTempDir("trk-t-");
  const git = (...a) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=.git/none", ...a],
      { windowsHide: true, cwd: src, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  try {
    git("init", "-q");
    source(src, 1);
    git("add", "-A");
    git("commit", "-q", "-m", "v1");
    const v1 = git("rev-parse", "HEAD");
    put(tgt, ".playdreams/config.json", j({ engine: "web" }));
    run(src, tgt);
    rmSync(join(tgt, ".playdreams/install-base"), { recursive: true, force: true }); // pre-record
    put(tgt, ".playdreams/harness-version.json", j({ version: "9.1", commit: v1 }));
    put(tgt, JEN, `${trackJen(1)}my own line\n`);
    source(src, 2);
    git("add", "-A");
    git("commit", "-q", "-m", "v2");
    const report = run(src, tgt);
    assert.equal(read(tgt, JEN), `${trackJen(2)}my own line\n`);
    assert.equal(existsSync(join(tgt, `${JEN}.harness-new`)), false, "no sidecar");
    assert.ok(report.mergedClean.includes(JEN), JSON.stringify(report.mergedClean));
  } finally {
    for (const d of [src, tgt]) rmSync(d, { recursive: true, force: true });
  }
});
