import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { spawn } from "./env-child.mjs";
import { endListener, listenerOf } from "./port-owner.mjs";

const TABLE = `
Aktive Verbindungen

  Proto  Lokale Adresse         Remoteadresse          Status           PID
  TCP    127.0.0.1:520          0.0.0.0:0              ABHÖREN          11
  TCP    127.0.0.1:52054        127.0.0.1:60000        HERGESTELLT      12
  TCP    0.0.0.0:52054          0.0.0.0:0              ABHÖREN          13
  TCP    127.0.0.1:52054        0.0.0.0:0              ABHÖREN          37188
`;

test("the listener of a port is found in any language, and only the listener", () => {
  assert.equal(listenerOf(TABLE, 52054), 37188);
  assert.equal(listenerOf(TABLE, 520), 11);
  assert.equal(listenerOf(TABLE, 60000), null);
  assert.equal(listenerOf("", 1), null);
});

test("nothing is ended without a port, or on another system", () => {
  const kill = () => assert.fail("ended something");
  assert.equal(endListener(undefined, { platform: "win32", kill }), false);
  assert.equal(endListener(52054, { platform: "linux", kill }), false);
});

test("the program on the port ends", { skip: process.platform !== "win32" }, async (t) => {
  const code = `const s=require("net").createServer().listen(0,"127.0.0.1",()=>console.log(s.address().port))`;
  const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => child.kill());
  const port = Number(await new Promise((r) => child.stdout.once("data", r)));
  const ended = new Promise((r) => child.once("exit", r));
  assert.equal(endListener(port), true);
  await ended;
  const free = createServer();
  await new Promise((r, no) => free.once("error", no).listen(port, "127.0.0.1", r));
  free.close();
});
