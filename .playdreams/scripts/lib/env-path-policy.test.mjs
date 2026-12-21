import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkPublisherPath, checkPublisherTarget, forbiddenRoots } from "./env-path-policy.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const WIN = { platform: "win32", home: "C:\\Users\\me", osEnv: {} };
const MAC = { platform: "darwin", home: "/Users/me", osEnv: {} };
const LIN = { platform: "linux", home: "/home/me", osEnv: {} };
const CANARY = "fake-canary-3b7e1d90c4";

test("accepts studio folders outside home, in every spelling", () => {
  for (const p of [
    "C:\\projects\\studio\\.env.publisher",
    "C:/projects/studio/.env.publisher",
    "/c/projects/studio/.env.publisher",
  ])
    assert.equal(checkPublisherPath(p, WIN).ok, true, p);
  assert.equal(checkPublisherPath("/srv/studio/.env.publisher", LIN).ok, true);
  assert.equal(checkPublisherPath("/opt/studio/.env.publisher", MAC).ok, true);
});

test("rejects every path under home, on all three platforms (OD1)", () => {
  assert.equal(checkPublisherPath("C:\\Users\\me\\studio\\x", WIN).ok, false);
  assert.equal(checkPublisherPath("c:\\users\\ME\\x", WIN).ok, false); // case-insensitive on win32
  assert.equal(checkPublisherPath("/Users/me/projects/studio/.env.publisher", MAC).ok, false);
  assert.equal(checkPublisherPath("/USERS/ME/x", MAC).ok, false); // case-insensitive on darwin
  assert.equal(checkPublisherPath("/home/me/projects/studio/.env.publisher", LIN).ok, false);
  assert.equal(checkPublisherPath("/home/me/.env.publisher", LIN).ok, false);
  assert.equal(
    checkPublisherPath("/home/meagain/x", LIN).ok,
    true,
    "a sibling prefix is not 'under'",
  );
});

test("rejects OS and config directories", () => {
  const win = {
    ...WIN,
    osEnv: { LOCALAPPDATA: "D:\\AppData\\Local", PROGRAMDATA: "C:\\ProgramData" },
  };
  assert.equal(checkPublisherPath("D:\\AppData\\Local\\x", win).ok, false);
  assert.equal(checkPublisherPath("C:\\ProgramData\\x", win).ok, false);
  assert.equal(checkPublisherPath("C:\\Windows\\x", WIN).ok, false);
  assert.equal(checkPublisherPath("/etc/studio/x", LIN).ok, false);
  assert.equal(checkPublisherPath("/Library/studio/x", MAC).ok, false);
  assert.equal(
    checkPublisherPath("/cfg/x", { ...LIN, osEnv: { XDG_CONFIG_HOME: "/cfg" } }).ok,
    false,
  );
  assert.ok(forbiddenRoots(WIN).includes("C:\\Users\\me"));
});

test("rejects relative, unexpanded and template paths", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal ${HOME} is the input under test
  for (const p of ["studio/.env.publisher", "~/x", "%USERPROFILE%\\x", "$HOME/x", "${HOME}/x"])
    assert.equal(checkPublisherPath(p, WIN).ok, false, p);
  assert.equal(checkPublisherPath("C:\\projects\\s\\.env.publisher.example", WIN).ok, false);
});

// Real files. `home` is injected as an EMPTY directory, because os.tmpdir() is itself under the real
// home directory on Windows and would otherwise be refused (plan correction C6).
function fixture() {
  const base = makeTempDir("env-pp-");
  const home = join(base, "home");
  const allowed = join(base, "studio");
  mkdirSync(home);
  mkdirSync(allowed);
  return { base, home, allowed, ctx: { platform: process.platform, home, osEnv: {} } };
}

function trySymlink(target, path, type) {
  try {
    symlinkSync(target, path, type);
    return true;
  } catch (e) {
    if (e.code === "EPERM") return false; // Windows without Developer Mode
    throw e;
  }
}

test("target: missing file, directory, regular file", () => {
  const { allowed, ctx } = fixture();
  assert.equal(
    checkPublisherTarget(join(allowed, ".env.publisher"), ctx).code,
    "PUBLISHER_MISSING",
  );
  const dir = join(allowed, "adir");
  mkdirSync(dir);
  const r = checkPublisherTarget(dir, ctx);
  assert.equal(r.code, "PUBLISHER_UNREADABLE");
  assert.match(r.reason, /not a regular file/);
  const file = join(allowed, ".env.publisher");
  writeFileSync(file, `OPENAI_API_KEY=${CANARY}\n`, { mode: 0o600 });
  const ok = checkPublisherTarget(file, ctx);
  assert.equal(ok.ok, true);
  assert.ok(!JSON.stringify(ok).includes(CANARY));
});

test("target: a symlinked file that resolves under home is rejected", (t) => {
  const { home, allowed, ctx } = fixture();
  const real = join(home, ".env.publisher");
  writeFileSync(real, `OPENAI_API_KEY=${CANARY}\n`, { mode: 0o600 });
  const link = join(allowed, ".env.publisher");
  if (!trySymlink(real, link, "file"))
    return t.skip("file symlinks need Developer Mode on Windows");
  const r = checkPublisherTarget(link, ctx);
  assert.equal(r.code, "PUBLISHER_PATH_REJECTED");
  assert.ok(!r.reason.includes(CANARY));
});

test("target: a symlinked PARENT directory that resolves under home is rejected", () => {
  const { home, allowed, ctx } = fixture();
  mkdirSync(join(home, "real"));
  writeFileSync(join(home, "real", ".env.publisher"), "A=1\n", { mode: 0o600 });
  const linkDir = join(allowed, "linkdir");
  // A junction needs no privilege on Windows; "dir" is ignored on POSIX.
  symlinkSync(join(home, "real"), linkDir, process.platform === "win32" ? "junction" : "dir");
  assert.equal(
    checkPublisherTarget(join(linkDir, ".env.publisher"), ctx).code,
    "PUBLISHER_PATH_REJECTED",
  );
});

test("target: POSIX group/other permission bits are refused", {
  skip: process.platform === "win32",
}, () => {
  const { allowed, ctx } = fixture();
  const file = join(allowed, ".env.publisher");
  writeFileSync(file, "A=1\n");
  chmodSync(file, 0o644);
  const r = checkPublisherTarget(file, ctx);
  assert.equal(r.code, "PUBLISHER_PERMISSIONS");
  assert.match(r.reason, /chmod 600/);
  assert.doesNotMatch(r.reason, /644/);
  chmodSync(file, 0o600);
  assert.equal(checkPublisherTarget(file, ctx).ok, true);
});

test("target: a FIFO is not a regular file", { skip: process.platform === "win32" }, (t) => {
  const { allowed, ctx } = fixture();
  const fifo = join(allowed, ".env.publisher");
  try {
    execFileSync("mkfifo", [fifo], { windowsHide: true });
  } catch {
    return t.skip("mkfifo not available");
  }
  assert.equal(checkPublisherTarget(fifo, ctx).code, "PUBLISHER_UNREADABLE");
});
