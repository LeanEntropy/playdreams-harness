// Two real server processes. The one that hosts the studio is killed in the middle of the other
// one's paid image: the caller must see the job at once, while the dead host's claim still counts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeProvider, paidProject, record, serverProcess } from "./studio-paid-testkit.mjs";
import { waitFor } from "./studio-testkit.mjs";

test("right after the kill pd_status lists the job, and the next art answer says it once", async (t) => {
  const provider = await fakeProvider({ slowMs: 60_000 });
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
    ...{ workdir: root, characterId: "goblin", prompt: "a goblin", model: "gpt-image-2.5-flare" },
  });
  await waitFor(() => provider.paid === 1, 30_000, "the paid request");
  const quote = async (s) =>
    JSON.stringify(await s.tool("art_quote", { prompt: "x", model: "gpt-image-2.5-flare" }));
  for (const s of [first, second])
    assert.doesNotMatch(await quote(s), /\[paid jobs\]/, "a healthy job gives no notice");
  first.child.kill("SIGKILL");
  const answer = await call;
  assert.match(JSON.stringify(answer), /may have been charged.*pd_status/);
  const { unsettledPaidJobs: open } = await second.status();
  assert.ok(
    record(store, "image").lease.expiresAt > Date.now() + 60_000,
    "the claim is still live",
  );
  assert.deepEqual([open?.count, open.jobs[0].id], [1, "i-002"]);
  assert.match(open.jobs[0].outcome, /still running or unknown: don't send it again/);
  assert.ok(open.usd > 0);
  const said = `${JSON.stringify(answer)}${await quote(second)}`;
  assert.match(said, /\[paid jobs\] image i-002 \(\$[\d.]+\): still running or unknown/);
  const again = await quote(second);
  assert.doesNotMatch(again, /\[paid jobs\]/);
  assert.equal(provider.paid, 1);
});
