// `pd-key.mjs connect` sends the gh token only with consent: `--allow-gh`, or a yes at the prompt
// showing GH_CONSENT. Otherwise it prints the consent line and goes on without gh. In-process, with
// an injected gh (`run`) and pd-auth transport: no network, no real gh, no browser.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { GH_CONSENT } from "./lib/pd-key-gh.mjs";
import { PD_USERS_ORIGIN } from "./lib/pd-origins.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HELP, main } from "./pd-key.mjs";

// Secret-shaped fixtures are assembled at runtime so the source never holds a full token match
// (GitHub push protection blocks the public export on one). The runtime value is unchanged.
const fake = (...parts) => parts.join("");

const TOKEN = fake("gho_", "abcdefghijklmnopqrstuvwxyz0123");
const START = {
  device_code: "D".repeat(43),
  user_code: "BCDF-GHJK",
  verification_uri: `${PD_USERS_ORIGIN}/connect`,
  interval: 5,
  expires_in: 600,
};

function setup() {
  const home = makeTempDir("pdkey-consent-");
  const keyFile = join(home, "auth", "pd-key.json");
  const env = { PLAYDREAMS_MCP_TOKEN_FILE: keyFile, PLAYDREAMS_TEST_CHILD: "1" };
  const ghSent = [];
  const fetchFn = async (url, init) => {
    const u = new URL(url);
    const out = (st, b) => new Response(JSON.stringify(b), { status: st });
    if (u.pathname === "/v1/login/gh") {
      ghSent.push(JSON.parse(init.body).token);
      return out(200, { key_id: "k1", login: "ada", account: "ada" });
    }
    if (u.pathname === "/v1/connect/start") return out(200, START);
    return out(200, {});
  };
  // gh installed and logged in; icacls answered (the key file's ACL step); nothing else exists.
  const run = (cmd, args) => {
    if (cmd === "icacls") return { status: 0, stdout: "" };
    if (cmd === "gh" && args[1] === "token") return { status: 0, stdout: TOKEN };
    if (cmd === "gh") return { status: 0, stdout: "" };
    return { status: 1, stdout: "", stderr: "" };
  };
  const lines = [];
  const errs = [];
  const go = (argv, ask) =>
    main([...argv, "--json", "--no-browser", "--root", home], {
      env,
      run,
      fetchFn,
      ask,
      out: (l) => lines.push(l),
      err: (l) => errs.push(l),
    });
  return { go, ghSent, errs };
}

test("connect without --allow-gh prints the consent line and never sends the gh token", async () => {
  const s = setup();
  const code = await s.go(["connect"]);
  assert.equal(code, 3, "fell through to the browser (pending)");
  assert.deepEqual(s.ghSent, []);
  assert.ok(s.errs.some((l) => l.includes(GH_CONSENT) && l.includes("--allow-gh")));
});

test("an interactive no skips gh; an interactive yes or --allow-gh uses it", async () => {
  const no = setup();
  const asked = [];
  await no.go(["connect"], async (q) => {
    asked.push(q);
    return false;
  });
  assert.ok(asked[0].includes(GH_CONSENT));
  assert.deepEqual(no.ghSent, []);
  const yes = setup();
  assert.equal(await yes.go(["connect"], async () => true), 0);
  assert.deepEqual(yes.ghSent, [TOKEN]);
  const flag = setup();
  assert.equal(await flag.go(["connect", "--allow-gh"]), 0);
  assert.deepEqual(flag.ghSent, [TOKEN]);
  assert.ok(HELP.join("\n").includes("--allow-gh"));
});
