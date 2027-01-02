// .playdreams/scripts/companion-publish.test.mjs

import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { test } from "node:test";
import { writePage } from "./companion-page.mjs";
import {
  collectAssetRefs,
  collectPublishFiles,
  normalizeRef,
  publishSite,
  r2KeyFor,
  uploadFile,
} from "./companion-publish.mjs";
import { appendEvent } from "./decision-companion.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

test("normalizeRef strips leading slashes/./, passes through project-relative paths, drops external refs", () => {
  assert.equal(normalizeRef("art/hero.png"), "art/hero.png");
  assert.equal(normalizeRef("/.export/web/index.html"), ".export/web/index.html");
  assert.equal(normalizeRef("./art/hero.png"), "art/hero.png");
  assert.equal(normalizeRef("https://cdn.example.com/x.png"), null);
  assert.equal(normalizeRef("data:image/png;base64,AAAA"), null);
});

// ---- traversal hardening: a ref must never escape the project root ----
test('normalizeRef rejects a ".." traversal segment -- must never be turned into an R2 key like "sub/../outside"', () => {
  assert.equal(normalizeRef("../outside/secret.txt"), null);
  assert.equal(normalizeRef("art/../../../etc/passwd"), null);
  assert.equal(normalizeRef("/../outside/secret.txt"), null);
  assert.equal(
    normalizeRef("art\\..\\..\\outside\\secret.txt"),
    null,
    "backslash-separated traversal also rejected",
  );
  // a legitimate ".." SUBSTRING that is not its own path segment must survive
  assert.equal(normalizeRef("art/da..ta/x.png"), "art/da..ta/x.png");
});

test('collectPublishFiles: a "../outside" ref never produces a publish entry outside the project root', () => {
  const root = makeTempDir("companion-pub-trav-");
  const outsideDir = makeTempDir("companion-pub-outside-");
  try {
    const dir = join(root, ".playdreams", "var", "companion");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), "<html></html>");
    writeFileSync(join(outsideDir, "secret.txt"), "SECRET");
    // author a ref that, if unguarded, would resolve relative to root's parent
    // (tmpdir()) into the sibling outsideDir -- can't name outsideDir's exact
    // random suffix from inside the ref, so instead prove the guard via a ref
    // that resolves outside root entirely and confirm nothing outside root
    // ever appears in the published file list.
    writePage(
      {
        slug: "art-mood",
        title: "Mood",
        author: "jen",
        blocks: [{ type: "art-version", img: "../../outside/secret.txt" }],
      },
      dir,
      () => "2026-07-07T00:00:00Z",
    );
    const files = collectPublishFiles(root, dir);
    for (const f of files)
      assert.ok(f.startsWith(root), `no published file may resolve outside the project root: ${f}`);
    assert.ok(
      !files.some((f) => f.includes("secret.txt")),
      "the traversal ref must never resolve to a publish file",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("collectAssetRefs walks pages, rounds, and sessions for every referenced asset", () => {
  const dir = makeTempDir("companion-pub-");
  try {
    writePage(
      {
        slug: "art-mood",
        title: "Mood",
        author: "jen",
        blocks: [
          { type: "art-version", img: "art/mood-v2.png", history: [{ img: "art/mood-v1.png" }] },
          { type: "compare", a: "art/a.png", b: "art/b.png" },
          { type: "gallery", items: [{ img: "art/g1.png" }, { img: "art/g2.png" }] },
          { type: "media", src: "art/clip.mp4", poster: "art/poster.png" },
          { type: "diagram", svg: ".playdreams/var/companion/diagrams/loop.svg" },
          { type: "play", src: ".export/web/index.html" },
          { type: "prose", md: "see ![ref](art/inline.png)" },
        ],
      },
      dir,
      () => "2026-07-07T00:00:00Z",
    );
    appendEvent(
      {
        agent: "jen",
        round: 1,
        optionId: "A",
        payloadKind: "image",
        payloadRef: "art/round-a.png",
        context: "art/round-a-ctx.png",
      },
      join(dir, "decisions.events"),
      () => "2026-07-07T00:00:00Z",
    );
    mkdirSync(join(dir, "sessions"), { recursive: true });
    writeFileSync(
      join(dir, "sessions", "s1.session.json"),
      JSON.stringify({
        id: "s1",
        mode: "visual-choice",
        options: [{ id: "a", image: "art/opt-a.png", context: "art/opt-a-ctx.png" }],
      }),
    );
    const refs = collectAssetRefs(dir);
    for (const expected of [
      "art/mood-v2.png",
      "art/mood-v1.png",
      "art/a.png",
      "art/b.png",
      "art/g1.png",
      "art/g2.png",
      "art/clip.mp4",
      "art/poster.png",
      ".playdreams/var/companion/diagrams/loop.svg",
      ".export/web/index.html",
      "art/inline.png",
      "art/round-a.png",
      "art/round-a-ctx.png",
      "art/opt-a.png",
      "art/opt-a-ctx.png",
    ])
      assert.ok(refs.includes(expected), `missing ${expected}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("collectPublishFiles mirrors generated html/assets/diagrams plus every referenced asset that exists on disk", () => {
  const root = makeTempDir("companion-pub-root-");
  try {
    const dir = join(root, ".playdreams", "var", "companion");
    mkdirSync(join(dir, "assets"), { recursive: true });
    writeFileSync(join(dir, "assets", "companion.css"), "body{}");
    writeFileSync(join(dir, "index.html"), "<html></html>");
    mkdirSync(join(dir, "diagrams"), { recursive: true });
    writeFileSync(join(dir, "diagrams", "loop.svg"), "<svg/>");
    writePage(
      {
        slug: "art-mood",
        title: "Mood",
        author: "jen",
        blocks: [{ type: "art-version", img: "art/mood.png" }],
      },
      dir,
      () => "2026-07-07T00:00:00Z",
    );
    mkdirSync(join(root, "art"), { recursive: true });
    writeFileSync(join(root, "art", "mood.png"), "PNGDATA");
    // a referenced asset that does NOT exist on disk must be silently skipped
    const files = collectPublishFiles(root, dir);
    const rels = files.map((f) => relative(root, f).split(sep).join("/"));
    assert.ok(rels.includes(".playdreams/var/companion/index.html"));
    assert.ok(rels.includes(".playdreams/var/companion/assets/companion.css"));
    assert.ok(rels.includes(".playdreams/var/companion/diagrams/loop.svg"));
    assert.ok(rels.includes("art/mood.png"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collectPublishFiles mirrors a whole opaque bundle directory (.export/web) when the Latest Build exists", () => {
  const root = makeTempDir("companion-pub-build-");
  try {
    const dir = join(root, ".playdreams", "var", "companion");
    mkdirSync(dir, { recursive: true });
    const buildDir = join(root, ".export", "web");
    mkdirSync(buildDir, { recursive: true });
    writeFileSync(join(buildDir, "index.html"), "<html></html>");
    writeFileSync(join(buildDir, "index.wasm"), "WASM");
    writeFileSync(join(buildDir, "index.pck"), "PCK");
    const files = collectPublishFiles(root, dir);
    const rels = files.map((f) => relative(root, f).split(sep).join("/"));
    assert.ok(rels.includes(".export/web/index.html"));
    assert.ok(rels.includes(".export/web/index.wasm"));
    assert.ok(rels.includes(".export/web/index.pck"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("r2KeyFor maps a project-root file to <subdomain>/<relative-path>", () => {
  const root = join(tmpdir(), "r2key-root");
  assert.equal(
    r2KeyFor(root, join(root, ".playdreams", "var", "companion", "index.html"), "maj"),
    "maj/.playdreams/var/companion/index.html",
  );
  assert.equal(r2KeyFor(root, join(root, "art", "hero.png"), "maj"), "maj/art/hero.png");
});

test("collectPublishFiles excludes authoring sources -- never publishes internal write-back state", () => {
  const root = makeTempDir("companion-pub-excl-");
  try {
    const dir = join(root, ".playdreams", "var", "companion");
    mkdirSync(join(dir, "sessions"), { recursive: true });
    writeFileSync(join(dir, "index.html"), "<html></html>");
    writeFileSync(join(dir, "x.page.json"), "{}");
    writeFileSync(join(dir, "sessions", "x.session.json"), "{}");
    writeFileSync(join(dir, "decisions.events"), "");
    writeFileSync(join(dir, "replies.events"), "");
    writeFileSync(join(dir, "agent.events"), "");
    writeFileSync(join(dir, "archive.json"), "{}");
    writeFileSync(join(dir, ".replies-cursor"), "0");
    const files = collectPublishFiles(root, dir);
    const rels = files.map((f) => relative(root, f).split(sep).join("/"));
    assert.ok(rels.includes(".playdreams/var/companion/index.html"));
    for (const excluded of [
      ".playdreams/var/companion/x.page.json",
      ".playdreams/var/companion/sessions/x.session.json",
      ".playdreams/var/companion/decisions.events",
      ".playdreams/var/companion/replies.events",
      ".playdreams/var/companion/agent.events",
      ".playdreams/var/companion/archive.json",
      ".playdreams/var/companion/.replies-cursor",
    ])
      assert.ok(!rels.includes(excluded), `must not publish ${excluded}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("uploadFile runs `wrangler r2 object put <bucket>/<key> --file <path> --remote` with verbatim args and NO shell", () => {
  let call;
  const run = (bin, args, opts) => {
    call = { bin, args, opts };
    return { status: 0, stdout: "Uploaded" };
  };
  const r = uploadFile({ absPath: "/tmp/x.png", key: "maj/art/x.png", run });
  assert.equal(r.ok, true);
  assert.equal(call.bin, "wrangler");
  assert.deepEqual(call.args, [
    "r2",
    "object",
    "put",
    "companion-sites/maj/art/x.png",
    "--file",
    "/tmp/x.png",
    "--remote",
  ]);
  assert.equal(call.opts.shell, undefined);
});

// ---- CRITICAL fix: command injection / word-splitting via shell:true ----
//
// uploadFile spawns wrangler with shell:true (required on Windows -- wrangler
// resolves to wrangler.cmd, and Node post-CVE-2024-27980 refuses to spawn a
// .cmd without a shell). shell:true joins [command, ...args] into ONE line
// for cmd.exe instead of passing a real argv array, so an unquoted absPath/
// key containing a space silently word-splits the invocation, and one
// containing a cmd.exe metacharacter (`& | ^ < >`) is genuine command
// injection -- companion asset filenames can originate from web/CC0 fetches,
// so they're externally influenceable. Fixed by wrapping every interpolated
// value in double quotes (a valid Windows path can never contain a literal
// `"`, so this is always safe and keeps the value as ONE argv token) plus a
// guard that rejects (rather than passes to `run`) any value beginning with
// "-", which would otherwise be read as a wrangler flag.

test("uploadFile: a path/key containing a SPACE and a cmd.exe metacharacter reaches `run` as one intact, verbatim argument", () => {
  let call;
  const run = (bin, args) => {
    call = { bin, args };
    return { status: 0, stdout: "Uploaded" };
  };
  const absPath = "C:\\Users\\Jane Doe\\art\\evil & calc.png";
  const key = "maj/art/evil & calc.png";
  const r = uploadFile({ absPath, key, run });
  assert.equal(r.ok, true);
  assert.equal(call.args.length, 7, "no extra array entries -- the space was not word-split");
  const fileArg = call.args[call.args.indexOf("--file") + 1];
  assert.equal(fileArg, absPath, "the dangerous value arrives as ONE argv element, verbatim");
  assert.equal(call.args[3], `companion-sites/${key}`);
});

test('uploadFile: refuses without calling `run` when bucket/key/absPath begins with "-" (argument-injection guard)', () => {
  let called = false;
  const run = () => {
    called = true;
    return { status: 0 };
  };

  const r1 = uploadFile({ absPath: "-rf", key: "maj/x.png", run });
  assert.equal(r1.ok, false);
  assert.match(r1.message, /unsafe absPath/);

  const r2 = uploadFile({ absPath: "/tmp/x.png", key: "-evil", run });
  assert.equal(r2.ok, false);
  assert.match(r2.message, /unsafe key/);

  const r3 = uploadFile({ absPath: "/tmp/x.png", key: "maj/x.png", bucket: "-evil", run });
  assert.equal(r3.ok, false);
  assert.match(r3.message, /unsafe bucket/);

  assert.equal(called, false, "run must never be invoked once an unsafe arg is detected");
});

test('uploadFile: refuses without calling `run` when a value contains a %VAR%-shaped double "%" (cmd.exe expansion guard, matches assertSafeRemoteCommand)', () => {
  let called = false;
  const run = () => {
    called = true;
    return { status: 0 };
  };

  const r1 = uploadFile({ absPath: "C:\\Users\\Jane\\%APPDATA%\\evil.png", key: "maj/x.png", run });
  assert.equal(r1.ok, false);
  assert.match(r1.message, /%VAR%/);

  const r2 = uploadFile({ absPath: "/tmp/x.png", key: "maj/%COMSPEC%.png", run });
  assert.equal(r2.ok, false);
  assert.match(r2.message, /%VAR%/);

  assert.equal(called, false, "run must never be invoked once an unsafe %VAR% arg is detected");

  // a single literal "%" (no closing pair) is not %VAR%-shaped and must NOT be rejected
  const okRun = (_bin, _args) => ({ status: 0, stdout: "Uploaded" });
  const r3 = uploadFile({ absPath: "/tmp/100%.png", key: "maj/100%.png", run: okRun });
  assert.equal(r3.ok, true);
});

test("uploadFile: missing wrangler is a non-fatal miss with guidance", () => {
  const run = () => ({ error: { code: "ENOENT" } });
  const r = uploadFile({ absPath: "/tmp/x.png", key: "maj/x.png", run });
  assert.equal(r.ok, false);
  assert.match(r.message, /wrangler not found/);
});

test("uploadFile: non-zero exit surfaces the last output line, non-fatal", () => {
  const run = () => ({ status: 1, stderr: "boom: bucket not found" });
  const r = uploadFile({ absPath: "/tmp/x.png", key: "maj/x.png", run });
  assert.equal(r.ok, false);
  assert.match(r.message, /boom/);
});

test("publishSite: uploads every collected file and summarizes; never throws with no subdomain", () => {
  const root = makeTempDir("companion-pub-site-");
  try {
    const dir = join(root, ".playdreams", "var", "companion");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), "<html></html>");
    const calls = [];
    const run = (_bin, args) => {
      calls.push(args);
      return { status: 0, stdout: "ok" };
    };
    const r = publishSite({ root, subdomain: "maj", companionDir: dir, run });
    assert.equal(r.ok, true);
    assert.equal(r.uploaded, 1);
    assert.equal(calls.length, 1);

    const noSub = publishSite({
      root,
      companionDir: dir,
      run: () => {
        throw new Error("must not run");
      },
    });
    assert.equal(noSub.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
