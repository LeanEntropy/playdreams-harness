import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  BUNDLETOOL_SHA256,
  BUNDLETOOL_VERSION,
  resolveBundletool,
  resolveJavaBin,
  runBundletool,
} from "./bundletool.mjs";

// A fetch() stand-in: hands back `bytes` with the given ok/status, mimicking the Response shape
// resolveBundletool consumes (res.ok, res.status, res.arrayBuffer()).
function fakeFetch(bytes, { ok = true, status = 200 } = {}) {
  return async () => ({ ok, status, arrayBuffer: async () => Uint8Array.from(bytes).buffer });
}
const throwingFetch = () => {
  throw new Error("fetch must not be called");
};
const sha = (bytes) => createHash("sha256").update(Buffer.from(bytes)).digest("hex");

test("env var wins — $BUNDLETOOL_JAR present short-circuits before cache/fetch", async () => {
  const r = await resolveBundletool(
    { BUNDLETOOL_JAR: "C:/custom/bundletool.jar" },
    {
      existsFn: (p) => p === "C:/custom/bundletool.jar",
      fetchImpl: throwingFetch, // proves no download happens
      jarPath: "C:/repo/.playdreams/tools/bundletool.jar",
    },
  );
  assert.equal(r.ok, true);
  assert.equal(r.source, "env");
  assert.equal(r.jarPath, "C:/custom/bundletool.jar");
});

test("env var set but file missing → falls through (does not claim env)", async () => {
  const jarPath = "C:/repo/.playdreams/tools/bundletool.jar";
  const r = await resolveBundletool(
    { BUNDLETOOL_JAR: "C:/gone.jar" },
    { existsFn: (p) => p === jarPath, fetchImpl: throwingFetch, jarPath },
  );
  assert.equal(r.ok, true);
  assert.equal(r.source, "cache"); // fell through env → cache
});

test("cache wins — the in-repo jar resolves without fetching", async () => {
  const jarPath = "C:/repo/.playdreams/tools/bundletool.jar";
  const r = await resolveBundletool(
    {},
    { existsFn: (p) => p === jarPath, fetchImpl: throwingFetch, jarPath },
  );
  assert.equal(r.ok, true);
  assert.equal(r.source, "cache");
  assert.equal(r.jarPath, jarPath);
});

test("fetch happy path — verified bytes are cached and reported as 'fetched'", async () => {
  const bytes = [1, 2, 3, 4, 5];
  const writes = [];
  const mkdirs = [];
  const r = await resolveBundletool(
    {},
    {
      existsFn: () => false, // nothing present anywhere
      fetchImpl: fakeFetch(bytes),
      expectedSha: sha(bytes), // pin matches the mocked download
      jarPath: "C:/repo/.playdreams/tools/bundletool.jar",
      writeFn: (p, b) => writes.push([p, b]),
      mkdirFn: (d) => mkdirs.push(d),
    },
  );
  assert.equal(r.ok, true);
  assert.equal(r.source, "fetched");
  assert.equal(writes.length, 1, "the verified jar is cached exactly once");
  assert.equal(writes[0][0], "C:/repo/.playdreams/tools/bundletool.jar");
  assert.ok(Buffer.isBuffer(writes[0][1]));
  assert.equal(mkdirs.length, 1, "the tools dir is created before writing");
});

test("hash mismatch — a jar that fails the pin is REJECTED and never cached", async () => {
  const bytes = [9, 9, 9, 9]; // sha will not equal the real pinned constant
  let wrote = false;
  const r = await resolveBundletool(
    {},
    {
      existsFn: () => false,
      fetchImpl: fakeFetch(bytes),
      // use the real BUNDLETOOL_SHA256 pin; the mocked bytes cannot match it
      jarPath: "C:/repo/.playdreams/tools/bundletool.jar",
      writeFn: () => {
        wrote = true;
      },
    },
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, "hash-mismatch");
  assert.equal(r.expected, BUNDLETOOL_SHA256);
  assert.equal(r.actual, sha(bytes));
  assert.equal(wrote, false, "a bad jar is NEVER written to the cache");
});

test("offline + no jar → { ok:false, reason:'unverifiable' } (blocked, not crashed)", async () => {
  const r = await resolveBundletool(
    {},
    {
      existsFn: () => false,
      fetchImpl: () => {
        throw new Error("getaddrinfo ENOTFOUND github.com");
      },
      jarPath: "C:/repo/.playdreams/tools/bundletool.jar",
    },
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, "unverifiable");
  assert.match(r.message, /offline/i);
});

test("allowFetch:false + no jar → unverifiable (never reaches the network)", async () => {
  const r = await resolveBundletool(
    {},
    {
      existsFn: () => false,
      fetchImpl: throwingFetch,
      allowFetch: false,
      jarPath: "C:/repo/.playdreams/tools/bundletool.jar",
    },
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, "unverifiable");
});

test("HTTP error (e.g. 404) → { ok:false, reason:'fetch-failed' }", async () => {
  const r = await resolveBundletool(
    {},
    {
      existsFn: () => false,
      fetchImpl: fakeFetch([], { ok: false, status: 404 }),
      jarPath: "C:/repo/.playdreams/tools/bundletool.jar",
    },
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, "fetch-failed");
  assert.equal(r.status, 404);
});

test("resolveJavaBin: JDK bin per-OS, else bare 'java' on PATH", () => {
  const norm = (p) => p.replaceAll("\\", "/");
  // Windows: <jdk>/bin/java.exe under a valid JAVA_HOME
  assert.equal(
    norm(
      resolveJavaBin(
        { JAVA_HOME: "C:/jdk" },
        (p) => norm(p) === "C:/jdk/bin" || norm(p) === "C:/jdk/bin/java.exe",
        "win32",
      ),
    ),
    "C:/jdk/bin/java.exe",
  );
  // POSIX: <jdk>/bin/java
  assert.equal(
    norm(
      resolveJavaBin(
        { JAVA_HOME: "/opt/jdk" },
        (p) => norm(p) === "/opt/jdk/bin" || norm(p) === "/opt/jdk/bin/java",
        "linux",
      ),
    ),
    "/opt/jdk/bin/java",
  );
  // No JDK discoverable → fall back to PATH lookup.
  assert.equal(
    resolveJavaBin({}, () => false, "linux"),
    "java",
  );
});

test("runBundletool: builds `<java> -jar <jar> <args>`, captures output, no jar guard", () => {
  let seen;
  const spawnImpl = (bin, args, optsArg) => {
    seen = { bin, args, optsArg };
    return { status: 0, stdout: "manifest-xml", stderr: "" };
  };
  const r = runBundletool(["dump", "manifest", "--bundle", "app.aab"], {
    jar: "C:/t/bundletool.jar",
    javaPath: "C:/jdk/bin/java.exe",
    spawnImpl,
  });
  assert.deepEqual(seen.args, [
    "-jar",
    "C:/t/bundletool.jar",
    "dump",
    "manifest",
    "--bundle",
    "app.aab",
  ]);
  assert.equal(seen.bin, "C:/jdk/bin/java.exe");
  assert.equal(seen.optsArg.encoding, "utf8"); // captured, not inherited
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "manifest-xml");

  // Missing jar is a clean failure object, never a spawn.
  const noJar = runBundletool(["version"], { spawnImpl: () => assert.fail("should not spawn") });
  assert.equal(noJar.code, 1);
  assert.match(noJar.stderr, /no jar/);
});

test("runBundletool: a spawn error surfaces in stderr with a non-zero code", () => {
  const r = runBundletool(["version"], {
    jar: "x.jar",
    spawnImpl: () => ({ status: null, error: new Error("ENOENT java"), stdout: "", stderr: "" }),
  });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /ENOENT java/);
});

test("the pin is a real, plausible bundletool version + a 64-hex sha256", () => {
  assert.match(BUNDLETOOL_VERSION, /^\d+\.\d+(\.\d+)?$/);
  assert.match(BUNDLETOOL_SHA256, /^[0-9a-f]{64}$/);
});
