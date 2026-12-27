import assert from "node:assert/strict";
import { test } from "node:test";
import { keepForward } from "./phone-forward.mjs";

/** A phone that remembers its forwards. `drop()` is what an adb restart or a pulled cable does. */
function fakePhone({ running = true } = {}) {
  const log = [];
  let forwards = "";
  let away = false;
  const run = async (_adb, [, serial, ...args]) => {
    assert.equal(serial, "9A1B");
    if (away) return null;
    const line = args.join(" ");
    if (line === "reverse --list") return forwards;
    log.push(line);
    if (args[0] === "reverse") forwards = "host-15 tcp:5173 tcp:5173\n";
    if (line.includes("pidof")) return running ? "4711\n" : null;
    return "";
  };
  return { log, run, drop: () => (forwards = ""), away: (v) => (away = v) };
}
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const phone = { adb: "adb", serial: "9A1B" };
const keep = (p, said = []) =>
  keepForward({
    phone,
    port: 5173,
    appId: "com.a.b",
    say: (m) => said.push(m),
    run: p.run,
    every: 5,
  });

test("a lost forward is set again and the app is restarted, which the person is told", async () => {
  const p = fakePhone();
  const said = [];
  const stop = keep(p, said);
  await nap(40);
  assert.deepEqual(
    p.log,
    ["reverse tcp:5173 tcp:5173"],
    "set once, and left alone while it is there",
  );
  p.away(true);
  p.drop();
  await nap(40);
  assert.equal(p.log.length, 1, "nothing is tried while the phone is away");
  p.away(false);
  await nap(60);
  await stop();
  assert.equal(p.log[1], "reverse tcp:5173 tcp:5173");
  assert.match(
    p.log.slice(2).join("\n"),
    /pidof com\.a\.b\n.*force-stop com\.a\.b\n.*monkey -p com\.a\.b/,
  );
  assert.equal(p.log.length, 5);
  assert.match(said.join(), /connection.*lost.*restarting/);
});

test("an app that is not running is not started", async () => {
  const p = fakePhone({ running: false });
  const stop = keep(p);
  await nap(30);
  p.drop();
  await nap(40);
  await stop();
  assert.ok(!p.log.some((l) => /monkey|force-stop/.test(l)));
});

test("after stopping, the forward is never set again", async () => {
  const p = fakePhone();
  await keep(p)();
  const n = p.log.length;
  p.drop();
  await nap(30);
  assert.equal(p.log.length, n);
});
