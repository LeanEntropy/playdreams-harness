// The real server processes of two sessions. The one that hosts the studio is closed while the other
// one's paid image runs: it stays until the image is recorded, past the last resort's 5 s, then ends.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fakeProvider,
  ledger,
  paidProject,
  record,
  serverProcess,
} from "./studio-paid-testkit.mjs";
import { waitFor } from "./studio-testkit.mjs";

const START_MS = 30_000;
const SLOW_MS = 9000;

test("the hosting session ends after the other session's paid image, not in the middle of it", async (t) => {
  const provider = await fakeProvider({ slowMs: SLOW_MS });
  const { root, store } = paidProject();
  const first = serverProcess(root);
  await first.is("host");
  const second = serverProcess(root);
  t.after(() => {
    first.child.kill("SIGKILL");
    second.child.kill("SIGKILL");
    provider.close();
  });
  await second.is("attached");
  const call = second.tool("art_generate_image", {
    workdir: root,
    characterId: "goblin",
    prompt: "a goblin",
    model: "gpt-image-2.5-flare",
  });
  await waitFor(() => provider.paid === 1, START_MS, "the paid request");
  const t0 = Date.now();
  first.child.stdin.end();
  assert.equal(await first.exit.after(SLOW_MS + 20_000), 0);
  assert.ok(Date.now() - t0 > 6000, "it waited for the image");
  assert.doesNotMatch(first.exit.stderr(), /still open after the input closed/);
  assert.match(first.exit.stderr(), /waiting for paid work before closing: image for goblin/);
  const answer = await call;
  assert.equal(answer.isError ?? false, false, JSON.stringify(answer));
  assert.equal(record(store, "image").jobState, "succeeded");
  assert.deepEqual([provider.paid, ledger(store)], [1, ["reserved", "submitted", "charged"]]);
});
