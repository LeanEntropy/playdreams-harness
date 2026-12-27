// The private copy that is sent instead of the project's file (lib/release-send.mjs).
import assert from "node:assert/strict";
import nodeFs, {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { sha256File } from "../release-verify-core.mjs";
import { plainPath } from "./release-apple-tool.mjs";
import {
  approvedCopy,
  cleanCopies,
  commandLines,
  copyFolder,
  dropCopy,
  sameHash,
} from "./release-send.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function setup() {
  const root = makeTempDir("send-");
  const file = join(root, "game.aab");
  writeFileSync(file, "the app");
  return { root, file, sha256: sha256File(file), key: "k-1" };
}
const left = (o) => existsSync(copyFolder(o.key, o.root));

test("the copy has the approved content and the same name, and is deleted by its key", () => {
  const o = setup();
  const r = approvedCopy({ ...o, sha256: o.sha256.replace("sha256:", "") });
  assert.equal(r.ok, true, r.reason);
  assert.equal(readFileSync(r.path, "utf8"), "the app");
  assert.match(r.path, /game\.aab$/);
  assert.equal(dropCopy(o.key, o), null);
  assert.equal(left(o), false);
  assert.equal(dropCopy(o.key, o), null, "twice does no harm");
});

test("another file, or no approved hash, leaves no copy", () => {
  const o = setup();
  writeFileSync(o.file, "a build nobody checked");
  for (const sha256 of [o.sha256, null, ""]) {
    assert.equal(approvedCopy({ ...o, sha256 }).status, "artifact_changed");
    assert.equal(left(o), false);
  }
});

test("AppStoreInfo.plist is copied when it was approved, and only with the approved content", () => {
  const o = setup();
  const plist = join(o.root, "AppStoreInfo.plist");
  writeFileSync(plist, "about the app");
  const storeInfo = sha256File(plist);
  const beside = (r) => join(dirname(r.path), "AppStoreInfo.plist");
  assert.equal(existsSync(beside(approvedCopy(o))), false, "it was not part of the approval");
  dropCopy(o.key, o);
  assert.equal(readFileSync(beside(approvedCopy({ ...o, storeInfo })), "utf8"), "about the app");
  dropCopy(o.key, o);
  writeFileSync(plist, "about another app");
  assert.equal(approvedCopy({ ...o, storeInfo }).status, "artifact_changed");
  rmSync(plist);
  assert.equal(approvedCopy({ ...o, storeInfo }).status, "copy_failed");
  assert.equal(left(o), false);
});

test("an iPhone app's private home folder has a plain path, also in a project that has none", () => {
  const o = setup();
  assert.equal(approvedCopy(o).home, undefined, "only an iPhone app needs one");
  dropCopy(o.key, o);
  const root = join(o.root, "Проект ゲーム");
  mkdirSync(root);
  const file = join(root, "game.ipa");
  writeFileSync(file, "the app");
  const { home, path } = approvedCopy({ ...o, root, file });
  const short = plainPath(dirname(path));
  assert.equal(home, join(short ?? dirname(path), "home"));
  mkdirSync(home);
  assert.ok(existsSync(join(dirname(path), "home")), "it is the same folder");
});

test("the listing is copied whole, and only when it is the approved one", () => {
  const o = setup();
  const from = join(o.root, "texts");
  mkdirSync(join(from, "a"), { recursive: true });
  writeFileSync(join(from, "a/title.txt"), "My Game");
  const hash = (root) => readFileSync(join(root, "a/title.txt"), "utf8");
  const listing = { from, dirs: ["a", "missing"], sha256: "My Game", hash };
  const r = approvedCopy({ key: o.key, root: o.root, listing });
  assert.equal(readFileSync(join(r.listingRoot, "a/title.txt"), "utf8"), "My Game");
  dropCopy(o.key, o);
  writeFileSync(join(from, "a/title.txt"), "Another text");
  assert.equal(approvedCopy({ key: o.key, root: o.root, listing }).status, "artifact_changed");
  assert.equal(left(o), false);
});

test("a full disk is said plainly, and leaves no half copy", () => {
  const o = setup();
  const copyFileSync = (_, to) => {
    writeFileSync(to, "hal");
    throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  };
  const r = approvedCopy({ ...o, fs: { ...nodeFs, copyFileSync } });
  assert.equal(r.status, "copy_failed");
  assert.match(r.reason, /the disk is full/);
  assert.match(r.next, /free some space.*approval still counts/);
  assert.equal(left(o), false);
});

test("a copy that another run is sending is neither used nor deleted", () => {
  const o = setup();
  mkdirSync(copyFolder(o.key, o.root));
  assert.equal(approvedCopy(o).status, "copy_failed");
  assert.equal(left(o), true);
});

test("a copy that cannot be deleted is named", () => {
  const o = setup();
  const rmSync = () => {
    throw Object.assign(new Error("busy"), { code: "EBUSY" });
  };
  assert.match(dropCopy(o.key, { ...o, fs: { ...nodeFs, rmSync } }), /EBUSY.*delete it yourself/);
});

test("two unknown hashes are not the same file", () => {
  assert.equal(sameHash(null, null), false);
  assert.equal(sameHash("sha256:", ""), false);
  assert.equal(sameHash("sha256:ab", "ab"), true);
});

test("a copy that was left behind is deleted, once nothing uses it any more", () => {
  const o = { ...setup(), pid: 4242 };
  const dir = copyFolder(o.key, o.root);
  assert.equal(approvedCopy(o).ok, true);
  const clean = (alive, commands) =>
    cleanCopies(o.root, { alive: () => alive, commands: () => commands });
  const kept = [`kept ${dir}: it is still in use`];
  assert.deepEqual(clean(true, []), kept, "the upload is running");
  assert.deepEqual(clean(false, [`fastlane supply --aab ${dir}/game.aab`]), kept, "fastlane is");
  assert.match(clean(false, null)[0], /^kept .*can't tell whether it is still in use/);
  assert.equal(left(o), true);
  assert.deepEqual(clean(false, ["node other.mjs"]), [`deleted ${dir}`]);
  assert.equal(left(o), false);
});

test("the process list comes from Windows' own PowerShell, by its full path", () => {
  const file = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  const asked = [];
  const exec = (program) => asked.push(program) && "node a.mjs\n";
  const tool = (name) => ({ file: name === "powershell" ? file : assert.fail(name), options: {} });
  assert.deepEqual(commandLines({ exec, tool, win: true }), ["node a.mjs"]);
  assert.deepEqual(asked, [file]);
  assert.equal(commandLines({ exec, win: true, tool: () => assert.fail() }), null);
});

test("a run without a file can't be seen in the process list, so its folder stays for a day", () => {
  const o = setup();
  approvedCopy({ key: o.key, root: o.root, pid: 4242 });
  const at = { alive: () => false, commands: () => [] };
  assert.match(cleanCopies(o.root, at)[0], /^kept .*can't tell whether it is still in use/);
  assert.match(cleanCopies(o.root, { ...at, now: Date.now() + 25 * 3600_000 })[0], /^deleted /);
});

test("only folders that the harness made itself are deleted", () => {
  const o = setup();
  const at = { alive: () => false, commands: () => [] };
  const mine = copyFolder("mine", o.root);
  mkdirSync(mine);
  writeFileSync(join(mine, "notes.txt"), "the user's");
  // A folder that was moved here, and one that a link points to.
  const moved = copyFolder("moved", o.root);
  mkdirSync(moved);
  const owner = { madeBy: "store-deploy", key: "another", pid: 1, holds: true };
  writeFileSync(join(moved, "owner.json"), JSON.stringify(owner));
  const real = join(o.root, "real");
  mkdirSync(real);
  writeFileSync(join(real, "owner.json"), JSON.stringify({ ...owner, key: "link" }));
  symlinkSync(real, copyFolder("link", o.root), "junction");
  assert.deepEqual(cleanCopies(o.root, at), []);
  for (const f of [mine, moved, real]) assert.ok(existsSync(f), f);
});
