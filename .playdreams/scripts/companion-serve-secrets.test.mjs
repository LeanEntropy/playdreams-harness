// What the Companion server refuses to serve: secret files under every spelling that opens them,
// and any request whose Host is not this machine (DNS rebinding). Fake values only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { publicHosts, register } from "./companion-registry.mjs";
import { createRouter, isProtectedTarget } from "./companion-router.mjs";
import { createCompanionServer } from "./companion-serve.mjs";
import { hostRefusal } from "./lib/companion-write-guard.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const T = { timeout: 30_000 };
const WIN = process.platform === "win32";
const FAKE = "FAKE_SECRET_VALUE_for_tests";
const PUBLIC = "tanks-companion.games.example";
const SECRETS = [
  ".env",
  ".env.local",
  ".env.publisher",
  "sub/.env.production",
  ".npmrc",
  "signing/release.keystore",
  "signing/AuthKey.p8",
  "signing/cert.pem",
  "signing/service-account-play.json",
  "signing/id_ed25519",
  "signing/credentials",
  "auth/pd-key.json",
  "auth/credentials.json",
  "auth/client_secret_1.json",
  "secrets.json",
  ".git-credentials",
  ".netrc",
  ".pypirc",
  ".envrc",
  ".env~",
  "signing/id_rsa.bak",
  "signing/release.keystore.bak",
  "signing/cert.pem.txt",
  ".git/config",
  "sub/.git/HEAD",
  "publisher.cfg", // named by PUBLISHER_ENV_FILE below
  ".playdreams/var/jen/sprite-studio/session-token",
];
const PUBLIC_FILES = {
  "index.html": "<html><head></head><body>page</body></html>",
  ".env.example": "KEY=",
  ".gitignore": "node_modules",
  "art/hero.png": "png",
  "art/backup~1.png": "png",
  "data/keys.json": "{}",
  "docs/credentials.md": "how to",
  "docs/environment.md": "env",
  "export/web/index.wasm": "wasm",
  "export/web/index.pck": "pck",
};

let root;
let server;
let port;
const put = (rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const listen = async (s) => {
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return s.address().port;
};

// node:http, so the path and Host reach the server exactly as each case spells them.
function ask(path, { method = "GET", headers = {}, to = port } = {}) {
  return new Promise((res, rej) => {
    const req = request({ host: "127.0.0.1", port: to, method, path, headers }, (r) => {
      let text = "";
      r.on("data", (c) => (text += c));
      r.on("end", () => res({ status: r.statusCode, text }));
    });
    req.on("error", rej);
    req.setTimeout(10_000, () => req.destroy(new Error("no answer")));
    req.end();
  });
}
async function refused(path, opts) {
  const r = await ask(path, opts);
  assert.ok(r.status === 403 || r.status === 404, `${path} -> ${r.status}`);
  assert.ok(!r.text.includes(FAKE), `${path} showed the secret`);
}

before(async () => {
  root = makeTempDir("companion-secrets-");
  for (const rel of SECRETS) put(rel, FAKE);
  put(".env", `${FAKE}=1\nPUBLISHER_ENV_FILE=${join(root, "publisher.cfg")}\n`);
  for (const [rel, text] of Object.entries(PUBLIC_FILES)) put(rel, text);
  server = createCompanionServer({ root, hosts: [PUBLIC] });
  port = await listen(server);
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(root, { recursive: true, force: true });
});

test("every protected file is refused, GET and HEAD", T, async () => {
  for (const rel of SECRETS) {
    await refused(`/${rel}`);
    await refused(`/${rel}`, { method: "HEAD" });
  }
});

test("a refused file answers exactly like a missing one", T, async () => {
  assert.deepEqual(await ask("/.env"), await ask("/no-such-file"));
});

test("other spellings of a protected file are refused", T, async () => {
  for (const p of [
    "/.ENV",
    "/%2eenv",
    "/%2Ee%6Ev",
    "/%252eenv",
    "//.env",
    "/./.env",
    "/art/../.env",
    "/art/..%2f.env",
    "/art%5c..%5c.env",
    "/.env?x=1",
    "/.env/",
    "/.env.",
    "/.env%20",
    "/.env.%20.",
    "/.env::$DATA",
    "/.env%3a%3a$DATA",
    "/.env:stream",
    "/signing/RELEASE.KEYSTORE",
    "/.GIT/config",
    "/.git./config",
    "/.git::$INDEX_ALLOCATION/config",
    "/signing/cert.pem::$DATA",
  ])
    await refused(p);
});

test("8.3 short names are refused", { ...T, skip: !WIN && "Windows only" }, async (t) => {
  const short = (rel) =>
    execFileSync("cmd", ["/d", "/s", "/c", `for %I in ("${join(root, rel)}") do @echo %~sI`], {
      encoding: "utf8",
      windowsHide: true,
      windowsVerbatimArguments: true,
    })
      .trim()
      .split("\\")
      .at(-1);
  const env = short(".env");
  if (!env.includes("~")) return t.skip("this volume makes no short names");
  for (const p of [`/${env}`, `/${env}.`, `/${env}::$DATA`, `/${short(".git")}/config`])
    await refused(p);
  await refused(`/signing/${short("signing/release.keystore")}`);
});

test("a link or junction to a protected file is refused by its real path", T, async (t) => {
  symlinkSync(join(root, ".git"), join(root, "art", "gitlink"), "junction");
  symlinkSync(join(root, "signing"), join(root, "art", "keys"), "junction");
  symlinkSync(join(root, ".playdreams/var/jen/sprite-studio"), join(root, "art", "st"), "junction");
  await refused("/art/gitlink/config");
  await refused("/art/keys/release.keystore");
  await refused("/art/st/session-token");
  symlinkSync(join(root, "docs"), join(root, "art", "docs"), "junction");
  assert.equal((await ask("/art/docs/environment.md")).status, 200, "ordinary links still work");
  try {
    symlinkSync(join(root, ".env"), join(root, "art", "notes.txt"), "file");
    symlinkSync(join(root, ".env"), join(root, "art", ".env.example"), "file");
  } catch (e) {
    if (e.code === "EPERM") return t.diagnostic("file symlinks need a Windows privilege: not run");
    throw e;
  }
  await refused("/art/notes.txt");
  await refused("/art/.env.example");
});

test("ordinary project files are still served", T, async () => {
  for (const rel of Object.keys(PUBLIC_FILES))
    assert.equal((await ask(`/${rel}`)).status, 200, rel);
});

test("Host is checked on every request, GET and HEAD included", T, async () => {
  for (const host of ["evil.example", `evil.example:${port}`, "127.0.0.1.evil.example"])
    for (const method of ["GET", "HEAD"])
      for (const path of ["/", "/index.html", "/art/hero.png"]) {
        const r = await ask(path, { method, headers: { host } });
        assert.equal(r.status, 403, `${method} ${path} as "${host}"`);
        assert.ok(!r.text.includes("page"));
      }
  const claims = { "x-forwarded-host": "localhost", "x-companion-subdomain": "tanks" };
  const r = await ask("/index.html", { headers: { host: "evil.example", ...claims } });
  assert.equal(r.status, 403, "no other header can vouch for the request");
  for (const host of [`127.0.0.1:${port}`, "localhost", "tanks.localhost:4100", PUBLIC])
    assert.equal((await ask("/index.html", { headers: { host } })).status, 200, host);
});

test("through the router: its hosts work, secrets and foreign hosts do not", T, async () => {
  const registryFile = join(root, "registry.json");
  register("tanks", port, { pid: process.pid }, registryFile);
  const router = createRouter({ base: "games.example", registryFile });
  const to = await listen(router);
  try {
    for (const host of ["tanks.localhost", PUBLIC]) {
      assert.equal((await ask("/index.html", { to, headers: { host } })).status, 200, host);
      for (const p of ["/.env", "/.env::$DATA", "/%252eenv", "/.git/config"]) {
        const r = await ask(p, { to, headers: { host } });
        assert.equal(r.status, 404);
        assert.match(r.text, /not available over the tunnel/, `${p} stops at the router`);
      }
    }
    const rebind = { host: "evil.example", "x-companion-subdomain": "tanks" };
    assert.equal((await ask("/index.html", { to, headers: rebind })).status, 403);
  } finally {
    router.closeAllConnections();
    router.close();
  }
});

test("isProtectedTarget, hostRefusal and publicHosts", () => {
  assert.ok(hostRefusal({}, [PUBLIC]), "no Host at all");
  assert.equal(hostRefusal({ host: `${PUBLIC.toUpperCase()}:4100` }, [PUBLIC]), null);
  assert.ok(hostRefusal({ host: `x.${PUBLIC}` }, [PUBLIC]));
  for (const p of [
    "/.env",
    "/a/.env.local",
    "/x.p8",
    "/.git",
    "/a/.GIT/HEAD",
    "/.env.example.local",
  ])
    assert.ok(isProtectedTarget(p), p);
  for (const p of ["/.env.example", "/environment", "/.github/x.yml", "/index.html", "/"])
    assert.ok(!isProtectedTarget(p), p);
  const env = { COMPANION_CLOUDFLARE_BASE_DOMAIN: "games.example" };
  assert.deepEqual(publicHosts("tanks", env), [PUBLIC]);
  assert.deepEqual(publicHosts("tanks", {}), []);
  assert.deepEqual(
    publicHosts("tanks", { COMPANION_CLOUDFLARE_PUBLIC_URL: "https://play.example/x" }),
    ["play.example"],
  );
  assert.deepEqual(publicHosts("tanks", { COMPANION_CLOUDFLARE_PUBLIC_URL: "not a url" }), []);
});
