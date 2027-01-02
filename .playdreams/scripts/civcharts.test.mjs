// civcharts.mjs CLI: argument mapping, output modes and exit codes, run in process with a stubbed
// fetch. No network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { main, parseArgs, textOf } from "./civcharts.mjs";
import { resetAuthMemory } from "./lib/civcharts-http.mjs";
import { json, project, stub } from "./lib/civcharts-testkit.mjs";

const sink = () => {
  const out = { text: "", write: (s) => (out.text += s) };
  return out;
};
async function runCli(argv, root, handler) {
  resetAuthMemory();
  const s = stub(handler);
  const stdout = sink();
  const stderr = sink();
  const code = await main(argv, {
    stdout,
    stderr,
    root,
    osEnv: {},
    fetchImpl: s.fetchImpl,
    sleep: async () => {},
  });
  return { code, stdout: stdout.text, stderr: stderr.text, calls: s.calls };
}
const pathOf = (u) => {
  const x = new URL(u);
  return `${x.pathname}${x.search}`;
};

test("parseArgs maps positionals and flags per subcommand", () => {
  assert.deepEqual(parseArgs(["search", "merge", "--store", "ios", "--limit", "5"]).params, {
    q: "merge",
    store: "ios",
    limit: "5",
  });
  assert.equal(parseArgs(["game", "android:com.a.b"]).params.id, "android:com.a.b");
  const h = parseArgs(["history", "ios:1", "--from", "2026-01-01", "--all", "--text"]);
  assert.deepEqual(h.params, { id: "ios:1", from: "2026-01-01" });
  assert.equal(h.all, true);
  assert.equal(h.text, true);
  assert.equal(parseArgs(["charts", "--root", "/x"]).root, "/x");
  assert.match(parseArgs(["nope"]).error, /unknown command/);
  assert.match(parseArgs(["charts", "--limit"]).error, /needs a value/);
  assert.match(parseArgs(["game", "a", "b"]).error, /unexpected argument/);
});

test("each subcommand calls its endpoint path", async () => {
  const root = project();
  const cases = [
    [["status"], "/api/v1/"],
    [["search", "puzzle"], "/api/v1/search?q=puzzle"],
    [["game", "android:com.a"], "/api/v1/games/android:com.a"],
    [["history", "ios:42", "--country", "us"], "/api/v1/games/ios:42/history?country=us"],
    [["charts", "--store", "android"], "/api/v1/charts?store=android"],
    [["trends"], "/api/v1/trends"],
    [["trend", "fam_0002"], "/api/v1/trends/fam_0002"],
    [
      ["trend-games", "fam_0002", "--label", "breakout"],
      "/api/v1/trends/fam_0002/games?label=breakout",
    ],
    [["publisher", "mini", "--store", "ios"], "/api/v1/publishers/mini?store=ios"],
    [["publishers-watch", "--days", "7"], "/api/v1/publishers-watch?days=7"],
  ];
  for (const [argv, want] of cases) {
    const r = await runCli([...argv, "--fresh"], root, () => json({ data: [] }));
    assert.equal(r.code, 0, `${argv.join(" ")}: ${r.stderr}`);
    assert.equal(pathOf(r.calls[0].url), want);
  }
});

test("exit codes: 0 ok, 3 unavailable (no key, busy), 1 API or usage error", async () => {
  const ok = await runCli(["charts"], project(), () => json({ data: [{ rank: 1, id: "ios:1" }] }));
  assert.equal(ok.code, 0);
  assert.deepEqual(JSON.parse(ok.stdout).data, [{ rank: 1, id: "ios:1" }]);
  const noKey = await runCli(["charts"], project(null), () => json({}));
  assert.equal(noKey.code, 3);
  assert.match(noKey.stderr, /^civcharts unavailable: noKey: no key/);
  const busy = await runCli(["charts"], project(), () => json({ error: { code: "busy" } }, 503));
  assert.equal(busy.code, 3);
  const api = await runCli(["game", "ios:9"], project(), () =>
    json({ error: { code: "notFound", message: "no such game" } }, 404),
  );
  assert.equal(api.code, 1);
  assert.match(api.stderr, /notFound: no such game/);
  const usage = await runCli(["game"], project(), () => json({}));
  assert.equal(usage.code, 1);
  assert.equal(usage.calls.length, 0);
});

test("--text prints one line per row and the attribution", () => {
  const t = textOf({
    data: [
      { rank: 1, id: "ios:1", name: "Alpha" },
      { place: 2, id: "ios:2", title: "Beta", developerName: "Pub" },
    ],
    asOf: "2026-11-25",
  });
  assert.equal(
    t,
    "1  ios:1  Alpha\n2  ios:2  Beta  Pub\nasOf: 2026-11-25\nData: CivCharts (civcharts.com)",
  );
  const o = textOf({ data: { name: "Mini", games: { android: [{ id: "android:a" }] } } });
  assert.match(o, /name: Mini\ngames\.android:\n {2}android:a/);
});
