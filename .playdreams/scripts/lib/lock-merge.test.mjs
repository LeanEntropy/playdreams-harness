// Lock surgery for the legacy-deps bridge: only what the bridged packages reach is re-added, a
// version clash is reported (never silently overwritten), and unbridging keeps what a retained
// package still needs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bridgeLock, reachableKeys, resolveLockDep, unbridgeLock } from "./lock-merge.mjs";

const OLD = {
  packages: {
    "": { dependencies: { gopeak: "^2.3.0", tsx: "4.0.0" } },
    "node_modules/gopeak": { version: "2.3.5", dependencies: { ws: "^8", sdk: "^1" } },
    "node_modules/gopeak/node_modules/ws": { version: "8.1.0" },
    "node_modules/ws": { version: "7.0.0" },
    "node_modules/sdk": { version: "1.0.0", dependencies: { zod: "^3" } },
    "node_modules/zod": { version: "3.1.0" },
    "node_modules/tsx": { version: "4.0.0" },
    "node_modules/dropped-by-release": { version: "1.0.0" },
  },
};
const SHIPPED = {
  packages: {
    "": { dependencies: { tsx: "4.0.0", sdk: "1.0.0" } },
    "node_modules/tsx": { version: "4.0.0" },
    "node_modules/sdk": { version: "1.0.0", dependencies: { zod: "^3" } },
    "node_modules/zod": { version: "3.2.0" },
  },
};

test("resolveLockDep follows node resolution: nearest nested copy, then up to the top level", () => {
  assert.equal(
    resolveLockDep(OLD.packages, "node_modules/gopeak", "ws"),
    "node_modules/gopeak/node_modules/ws",
  );
  assert.equal(resolveLockDep(OLD.packages, "node_modules/gopeak", "sdk"), "node_modules/sdk");
  assert.equal(resolveLockDep(OLD.packages, "node_modules/gopeak", "nope"), null);
});

test("reachableKeys walks only what the named packages need", () => {
  assert.deepEqual([...reachableKeys(OLD.packages, ["gopeak"])].sort(), [
    "node_modules/gopeak",
    "node_modules/gopeak/node_modules/ws",
    "node_modules/sdk",
    "node_modules/zod",
  ]);
});

test("bridgeLock re-adds the external subtree, reports a clash, never re-adds an unrelated old entry", () => {
  const { lock, added, conflicts } = bridgeLock(SHIPPED, OLD, { gopeak: "^2.3.0" });
  assert.equal(lock.packages[""].dependencies.gopeak, "^2.3.0");
  assert.deepEqual(added.sort(), ["node_modules/gopeak", "node_modules/gopeak/node_modules/ws"]);
  assert.deepEqual(conflicts, [{ key: "node_modules/zod", old: "3.1.0", shipped: "3.2.0" }]);
  assert.equal(lock.packages["node_modules/zod"].version, "3.2.0", "the shipped entry wins");
  assert.equal(lock.packages["node_modules/dropped-by-release"], undefined);
  assert.equal(SHIPPED.packages["node_modules/gopeak"], undefined, "inputs are not mutated");
});

test("unbridgeLock drops a package and the keys only it reached", () => {
  const { lock, added } = bridgeLock(SHIPPED, OLD, { gopeak: "^2.3.0" });
  const out = unbridgeLock(lock, added, ["gopeak"]);
  assert.equal(out.lock.packages[""].dependencies.gopeak, undefined);
  assert.equal(out.lock.packages["node_modules/gopeak"], undefined);
  assert.ok(out.lock.packages["node_modules/sdk"], "a shipped entry is never removed");
  const kept = unbridgeLock(lock, added, [], ["gopeak"]);
  assert.ok(
    kept.lock.packages["node_modules/gopeak/node_modules/ws"],
    "a retained package keeps its deps",
  );
});
