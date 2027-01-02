import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent as hash } from "../install-into.mjs";
import { execFileSync } from "./env-child.mjs";
import { writeBaseRecord } from "./install-base.mjs";
import { createBaseResolver, mergeThreeWay } from "./install-base-content.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const REL = "docs/x.md";
const SRC = "harness/x.md";
const OLD = "one\ntwo\nthree\n";
const NEW = "one\ntwo\nthree\nfour\n";
const LOCAL = "one\nLOCAL\nthree\n";

const rawGit = (args, cwd) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const git = (cwd, ...args) => rawGit(args, cwd);

function repo(prefix) {
  const dir = makeTempDir(prefix);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "config", "core.autocrlf", "false");
  return dir;
}

function commitFile(dir, rel, text) {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
  git(dir, "add", "--", rel);
  git(dir, "commit", "-q", "-m", "c");
  return git(dir, "rev-parse", "HEAD").trim();
}

const recordOf = (h, commit = null) => ({ schema: 1, version: "1", commit, files: { [REL]: h } });
const resolver = (o) => createBaseResolver({ hash, stockHashes: {}, sourceRoot: null, ...o });

test("record route: blob from the committed install-base store", () => {
  const target = makeTempDir("ibc-blob-");
  const blobs = new Map([[hash(OLD), OLD]]);
  writeBaseRecord(target, { version: "1", commit: null, files: { [REL]: hash(OLD) }, blobs });
  const r = resolver({ targetRoot: target, record: recordOf(hash(OLD)) });
  assert.equal(r.contentFor(REL, SRC, NEW), OLD);
});

test("record route: target git history finds the old blob by recorded hash", () => {
  const target = repo("ibc-th-");
  commitFile(target, REL, OLD);
  commitFile(target, REL, LOCAL);
  const r = resolver({ targetRoot: target, record: recordOf(hash(OLD)) });
  assert.equal(r.contentFor(REL, SRC, NEW), OLD);
});

test("record route: source repo at record.commit, verified against the recorded hash", () => {
  const target = makeTempDir("ibc-src-t-");
  const source = repo("ibc-src-");
  const c = commitFile(source, SRC, OLD);
  commitFile(source, SRC, NEW);
  const ok = resolver({ targetRoot: target, sourceRoot: source, record: recordOf(hash(OLD), c) });
  assert.equal(ok.contentFor(REL, SRC, NEW), OLD);
  const wrong = recordOf(hash("something else\n"), c);
  const bad = resolver({ targetRoot: target, sourceRoot: source, record: wrong });
  assert.equal(bad.contentFor(REL, SRC, NEW), null);
});

test("legacy route: source at tag codex-v<version> when no legacy.commit is known", () => {
  const target = makeTempDir("ibc-tag-t-");
  const source = repo("ibc-tag-");
  commitFile(source, SRC, OLD);
  git(source, "tag", "codex-v1.0.0");
  commitFile(source, SRC, NEW);
  const r = resolver({ targetRoot: target, sourceRoot: source, legacy: { version: "1.0.0" } });
  assert.equal(r.contentFor(REL, SRC, NEW), OLD);
});

test("legacy route: source at legacy.commit, rejected when stock hashes disown it", () => {
  const target = makeTempDir("ibc-lc-t-");
  const source = repo("ibc-lc-");
  const c = commitFile(source, SRC, OLD);
  commitFile(source, SRC, NEW);
  const legacy = { commit: c };
  const ok = resolver({ targetRoot: target, sourceRoot: source, legacy });
  assert.equal(ok.contentFor(REL, SRC, NEW), OLD);
  const stockHashes = { [SRC]: [hash(NEW)] };
  const bad = resolver({ targetRoot: target, sourceRoot: source, legacy, stockHashes });
  assert.equal(bad.contentFor(REL, SRC, NEW), null);
});

test("legacy route: target history accepts only a known stock blob", () => {
  const target = repo("ibc-lth-");
  commitFile(target, REL, OLD);
  commitFile(target, REL, LOCAL);
  const legacy = { version: "9.9.9" };
  const known = resolver({ targetRoot: target, legacy, stockHashes: { [SRC]: [hash(OLD)] } });
  assert.equal(known.contentFor(REL, SRC, NEW), OLD);
  const unknown = resolver({ targetRoot: target, legacy, stockHashes: { [SRC]: [hash("x\n")] } });
  assert.equal(unknown.contentFor(REL, SRC, NEW), null);
  assert.equal(resolver({ targetRoot: target, legacy }).contentFor(REL, SRC, NEW), null);
});

test("a bogus remote and a missing commit return null without throwing, fetching once", () => {
  const target = makeTempDir("ibc-bog-t-");
  const source = repo("ibc-bog-");
  commitFile(source, SRC, NEW);
  git(source, "remote", "add", "origin", join(target, "no-such-remote"));
  const calls = [];
  const gitRunner = (args, cwd) => {
    calls.push(args.join(" "));
    return rawGit(args, cwd);
  };
  const missing = "0123456789abcdef0123456789abcdef01234567";
  const r = resolver({
    targetRoot: target,
    sourceRoot: source,
    record: recordOf(hash(OLD), missing),
    gitRunner,
    legacy: { commit: missing, version: "0.0.1" },
  });
  assert.equal(r.contentFor(REL, SRC, NEW), null);
  assert.equal(r.contentFor("other.md", "other.md", NEW), null);
  const fetches = (needle) => calls.filter((c) => c.startsWith("fetch") && c.includes(needle));
  assert.equal(fetches(missing).length, 1);
  assert.equal(fetches("v0.0.1").length, 1);
});

test("no record and no legacy gives null", () => {
  const r = resolver({ targetRoot: makeTempDir("ibc-nil-") });
  assert.equal(r.contentFor(REL, SRC, NEW), null);
});

test("mergeThreeWay: CRLF ours merges clean against LF base/theirs and keeps CRLF", () => {
  const base = "a\nb\nc\nd\ne\n";
  const ours = "a\r\nMINE\r\nc\r\nd\r\ne\r\n";
  const theirs = "a\nb\nc\nd\nTHEIRS\n";
  const m = mergeThreeWay({ ours, base, theirs });
  assert.equal(m.clean, true);
  assert.equal(m.content, "a\r\nMINE\r\nc\r\nd\r\nTHEIRS\r\n");
});
