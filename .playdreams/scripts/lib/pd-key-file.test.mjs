import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  aclWarning,
  isPdKey,
  keyFileOverrideNote,
  keyFilePath,
  pendingPath,
  readKeyFile,
  rememberIdentity,
  restrictFileAcl,
  tightenKeyFile,
  writeKeyFile,
} from "./pd-key-file.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const KEY = `pdk_${"A".repeat(43)}`;
const fresh = () => join(makeTempDir("pdkey-"), "auth", "pd-key.json");

test("the key file path honours PLAYDREAMS_MCP_TOKEN_FILE", () => {
  const home = join("x", "home");
  const override = join("o", "x", "pd-key.json");
  assert.equal(keyFilePath({ env: { PLAYDREAMS_MCP_TOKEN_FILE: override }, home }), override);
  assert.equal(keyFileOverrideNote({ PLAYDREAMS_MCP_TOKEN_FILE: override }, { home }), null);
  assert.equal(keyFileOverrideNote({}, { home }), null);
  assert.equal(
    keyFilePath({ env: { PLAYDREAMS_MCP_TOKEN_FILE: "  " }, home }),
    join(home, ".playdreams", "auth", "pd-key.json"),
  );
  assert.equal(keyFilePath({ env: {}, home }), join(home, ".playdreams", "auth", "pd-key.json"));
  assert.equal(pendingPath("/a/pd-key.json"), "/a/pd-key.json.pending");
});

test("an override not named pd-key.json is ignored, with a note", () => {
  const home = join("x", "home");
  const def = join(home, ".playdreams", "auth", "pd-key.json");
  for (const bad of [
    join("o", "x", "mykey.json"),
    "C:\\o\\PD-KEY.JSON",
    "/o/pd-key.json.bak",
    "/o/",
  ]) {
    const env = { PLAYDREAMS_MCP_TOKEN_FILE: bad };
    assert.equal(keyFilePath({ env, home }), def, bad);
    assert.equal(
      keyFileOverrideNote(env, { home }),
      `[pd-key] note: PLAYDREAMS_MCP_TOKEN_FILE must end in pd-key.json; using ${def}`,
      bad,
    );
  }
  // Windows separators count as separators everywhere.
  const win = "C:\\o\\x\\pd-key.json";
  assert.equal(keyFilePath({ env: { PLAYDREAMS_MCP_TOKEN_FILE: win }, home }), win);
});

test("isPdKey tells a PD key from a legacy token", () => {
  assert.equal(isPdKey(KEY), true);
  for (const v of ["a".repeat(64), "pdk_short", "", undefined, `${KEY}x`, ` ${KEY}`])
    assert.equal(isPdKey(v), false);
});

test("writeKeyFile is atomic and private", () => {
  const p = fresh();
  const data = { key: KEY, key_id: "0a1b2c3d", identity: { method: "ssh", login: "alice" } };
  writeKeyFile(p, data);
  assert.deepEqual(readKeyFile(p), data);
  writeKeyFile(p, { ...data, key_id: "ffffffff" });
  assert.equal(readKeyFile(p).key_id, "ffffffff");
  assert.deepEqual(
    readdirSync(dirname(p)).filter((f) => f.endsWith(".tmp")),
    [],
  );
});

test("writeKeyFile sets 0700 on the directory and 0600 on the file", {
  skip: process.platform === "win32",
}, () => {
  const p = fresh();
  writeKeyFile(p, { key: KEY });
  assert.equal(statSync(dirname(p)).mode & 0o777, 0o700);
  assert.equal(statSync(p).mode & 0o777, 0o600);
});

test("a malformed key is dropped on read", () => {
  const p = fresh();
  writeKeyFile(p, { key: "pdk_short", identity: { login: "a" } });
  const r = readKeyFile(p);
  assert.ok(r);
  assert.equal("key" in r, false);
  assert.deepEqual(r.identity, { login: "a" });
  assert.equal(readKeyFile(join(dirname(p), "absent.json")), null);
});

test("an unparsable key file reads as null", () => {
  const p = fresh();
  writeKeyFile(p, { key: KEY });
  assert.ok(readFileSync(p, "utf8").includes("{"));
  writeFileSync(p, "{not json");
  assert.equal(readKeyFile(p), null);
  writeFileSync(p, "[1]");
  assert.equal(readKeyFile(p), null);
  assert.equal(readKeyFile(dirname(p)), null); // a directory is not a key file
});

test("rememberIdentity keeps an existing key", () => {
  const p = fresh();
  writeKeyFile(p, { key: KEY, key_id: "0a1b2c3d", identity: { login: "old" } });
  rememberIdentity(p, "alice");
  const r = readKeyFile(p);
  assert.equal(r.key, KEY);
  assert.equal(r.key_id, "0a1b2c3d");
  assert.equal(r.identity.login, "alice");
  const q = fresh();
  rememberIdentity(q, "bob");
  assert.deepEqual(readKeyFile(q), { identity: { login: "bob" } });
});

test("aclWarning names a non-user principal on Windows", () => {
  const p = "C:\\Users\\alice\\.playdreams\\auth\\pd-key.json";
  const env = { USERNAME: "alice" };
  const out = (body) => () => ({
    status: 0,
    stdout: `${p} ${body}\nSuccessfully processed 1 files`,
  });
  const loose = out("BUILTIN\\Users:(R)\n  NT AUTHORITY\\SYSTEM:(F)\n  ME\\alice:(F)");
  const note = aclWarning(p, { platform: "win32", run: loose, env });
  assert.equal(
    note,
    `[pd-key] note: ${p} is readable by BUILTIN\\Users; tighten it (current user only): icacls "${p}" /inheritance:r /grant:r "alice:F"`,
  );
  const tight = out("NT AUTHORITY\\SYSTEM:(F)\n  BUILTIN\\Administrators:(F)\n  ME\\alice:(F)");
  assert.equal(aclWarning(p, { platform: "win32", run: tight, env }), null);
  assert.equal(aclWarning(p, { platform: "linux", run: loose, env }), null);
});

// C3: on Windows the key file's own ACL is the current user only, set while the temp file is still
// empty (spawn mocked: no real icacls runs here).
test("writeKeyFile on Windows restricts the temp file's ACL before the key is written", () => {
  const p = fresh();
  const calls = [];
  const run = (cmd, args) => {
    calls.push({ cmd, args, size: statSync(args[0]).size });
    return { status: 0, stdout: "" };
  };
  const env = { USERNAME: "alice", USERDOMAIN: "BOX" };
  writeKeyFile(p, { key: KEY }, { platform: "win32", run, env });
  assert.equal(calls.length, 1);
  const [{ cmd, args, size }] = calls;
  assert.equal(cmd, "icacls");
  assert.match(args[0], /pd-key\.json\.\d+\.[0-9a-f]+\.tmp$/, "the temp file, before the rename");
  assert.deepEqual(args.slice(1), ["/inheritance:r", "/grant:r", "BOX\\alice:F"]);
  assert.equal(size, 0, "the ACL is set while the file is still empty");
  assert.equal(readKeyFile(p).key, KEY);
});

test("a failed icacls writes no secret: the empty temp goes, the old key file stays", () => {
  const p = fresh();
  writeKeyFile(p, { key: KEY, key_id: "0a1b2c3d" });
  const before = readFileSync(p, "utf8");
  const boom = () => {
    throw new Error("spawn icacls ENOENT");
  };
  const NEW = `pdk_${"B".repeat(43)}`;
  for (const run of [boom, () => ({ status: 5, stdout: "" })]) {
    assert.throws(
      () => writeKeyFile(p, { key: NEW }, { platform: "win32", run, env: { USERNAME: "a" } }),
      /could not restrict/,
    );
    assert.equal(readFileSync(p, "utf8"), before, "the previous key file is untouched");
    const left = readdirSync(dirname(p)).filter((n) => n.endsWith(".tmp"));
    assert.deepEqual(left, [], "no temp file is left behind");
    assert.equal(
      readdirSync(dirname(p)).some((n) => readFileSync(join(dirname(p), n), "utf8").includes(NEW)),
      false,
    );
  }
  let spawned = false;
  if (process.platform !== "win32") {
    writeKeyFile(fresh(), { key: KEY }, { platform: "linux", run: () => (spawned = true) });
    assert.equal(spawned, false);
  }
  assert.equal(restrictFileAcl(p, { run: () => ({ status: 5 }), env: { USERNAME: "a" } }), false);
  assert.equal(restrictFileAcl(p, { run: () => ({ status: 0 }), env: {} }), false, "no user");
});

// A fake icacls over an in-memory ACL: each entry { who, inherited }. No real ACL is touched.
function fakeIcacls(path, entries) {
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args.length === 1) {
      const lines = entries.map((e) => `${e.who}:${e.inherited ? "(I)" : ""}(R)`);
      return { status: 0, stdout: `${path} ${lines.join("\n  ")}\nSuccessfully processed 1 files` };
    }
    if (args[1] === "/inheritance:r") {
      for (let i = entries.length - 1; i >= 0; i--) if (entries[i].inherited) entries.splice(i, 1);
      const who = args[3].replace(/:F$/, "");
      if (!entries.some((e) => e.who === who)) entries.push({ who, inherited: false });
    }
    if (args[1] === "/remove:g") {
      const who = args[2].replace(/^\*/, "");
      for (let i = entries.length - 1; i >= 0; i--)
        if (entries[i].who === who) entries.splice(i, 1);
    }
    return { status: 0, stdout: "" };
  };
  return { run, calls };
}
const WIN_KEY = ["C:", "Users", "alice", ".playdreams", "auth", "pd-key.json"].join("\\");

test("tightenKeyFile on Windows drops inherited AND explicit foreign ACEs (CodexSandboxUsers)", () => {
  const env = { USERNAME: "alice", USERDOMAIN: "BOX" };
  const acl = [
    { who: "BOX\\CodexSandboxUsers", inherited: false },
    { who: "BUILTIN\\Users", inherited: true },
    { who: "NT AUTHORITY\\SYSTEM", inherited: true },
    { who: "BOX\\alice", inherited: true },
  ];
  const { run, calls } = fakeIcacls(WIN_KEY, acl);
  const note = tightenKeyFile(WIN_KEY, { platform: "win32", run, env });
  assert.match(
    note,
    /tightened .* to current user only \(removed BOX\\CodexSandboxUsers, BUILTIN\\Users\)/,
  );
  assert.deepEqual(
    acl.map((e) => e.who),
    ["BOX\\alice"],
  );
  assert.ok(calls.some((c) => c.includes("/inheritance:r") && c.includes("BOX\\alice:F")));
  assert.ok(calls.some((c) => c[2] === "/remove:g" && c[3] === "BOX\\CodexSandboxUsers"));
  assert.ok(
    calls.every((c) => c[0] === "icacls"),
    "only icacls, through the injected runner",
  );
  // Already tight: one read, no change, no note.
  const again = fakeIcacls(WIN_KEY, [{ who: "BOX\\alice", inherited: false }]);
  assert.equal(tightenKeyFile(WIN_KEY, { platform: "win32", run: again.run, env }), null);
  assert.equal(again.calls.length, 1);
});

test("tightenKeyFile reports the manual fix when icacls cannot tighten", () => {
  const env = { USERNAME: "alice" };
  const stuck = (_c, args) =>
    args.length === 1
      ? { status: 0, stdout: `${WIN_KEY} BOX\\CodexSandboxUsers:(R)\n  BOX\\alice:(F)` }
      : { status: 5, stdout: "" };
  const note = tightenKeyFile(WIN_KEY, { platform: "win32", run: stuck, env });
  assert.match(
    note,
    /is readable by BOX\\CodexSandboxUsers; tighten it .*\/inheritance:r \/grant:r "alice:F"/,
  );
});

test("tightenKeyFile on POSIX chmods a group/other-readable file to 600 (fake fs)", () => {
  let mode = 0o100644;
  const fsLike = {
    statSync: () => ({ mode }),
    chmodSync: (_p, m) => {
      mode = 0o100000 | m;
    },
  };
  const file = "/home/a/.playdreams/auth/pd-key.json";
  const note = tightenKeyFile(file, { platform: "linux", fsLike });
  assert.match(note, /tightened .* \(mode 644 -> 600\)/);
  assert.equal(mode & 0o777, 0o600);
  assert.equal(tightenKeyFile(file, { platform: "linux", fsLike }), null);
  const missing = {
    statSync: () => {
      throw new Error("ENOENT");
    },
    chmodSync: () => {},
  };
  assert.equal(tightenKeyFile(file, { platform: "linux", fsLike: missing }), null);
});
