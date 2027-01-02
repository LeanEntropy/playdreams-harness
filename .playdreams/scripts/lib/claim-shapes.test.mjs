// The outbound shape list is pinned: each refused shape names its reason, public prose passes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FILE_EXTS, PUBLIC_NAMES, SHAPES, shapeRefusals } from "./claim-shapes.mjs";
import { claimRefusals } from "./field-knowledge-nomination.mjs";

test("the shape list is pinned", () => {
  assert.deepEqual(
    SHAPES.map(([why]) => why.replace("the claim holds ", "")),
    [
      "a relative path",
      "a file name",
      "a URI",
      "an email address",
      "a host name",
      "a secret name",
      "a key-like run of base64 or hex",
      "an assignment",
      "SQL",
      "code syntax",
      "a brace",
      "a call chain",
      "a PowerShell cmdlet",
      "invisible characters",
      "a word mixing scripts",
    ],
  );
  assert.ok(PUBLIC_NAMES.includes("three.js") && FILE_EXTS.includes("gd"));
});

test("each project-code shape is refused with its reason", () => {
  const cases = [
    ["Load the board from res://x/y.gd before the first frame renders.", /URI/],
    ["Keep the spawn logic in scripts/foo.gd so it stays testable.", /relative path/],
    ["Rename player_controller.gd when the state machine grows.", /file name/],
    ["Rotate TENANT_SECRET whenever a build is shared outside the team.", /secret name/],
    ["Start every level with x = 3 lives for a forgiving first session.", /assignment/],
    ["Query it with SELECT a FROM b before building the leaderboard view.", /SQL/],
    ["Ask the author at someone@example.com before reusing the pack.", /email/],
    ["The key was 0123456789abcdef0123456789abcdef and it leaked.", /base64 or hex/],
    ["Fetch the latest list from api.example.com before a release.", /host name/],
    ["Wrap the handler in { } so the early exit stays scoped.", /brace/],
    ["Guard it with func ready() so the node is in the tree first.", /code syntax/],
    ["Call get_tree().create_timer(0.5) for a short delay.", /call chain/],
    ["Run Get-ChildItem before every export to list stale files.", /cmdlet/],
    ["Quok\u200bka players skip tutorials, so teach in level one.", /invisible/],
    ["Qu\u043ekka players skip tutorials, so teach in level one.", /mixing scripts/],
  ];
  for (const [claim, why] of cases) {
    const r = shapeRefusals(claim);
    assert.ok(
      r.some((x) => why.test(x)),
      `${claim} -> ${JSON.stringify(r)}`,
    );
    assert.ok(claimRefusals(claim).length > 0, claim);
  }
});

test("public API prose and public product names pass", () => {
  for (const claim of [
    "Call move_and_slide() once per physics frame, after the velocity is final, or bodies jitter.",
    "A CanvasItem modulate tween reads smoother than swapping textures for a hit flash.",
    "three.js and Node.js both stay fast when geometry is merged before the first render.",
    "Return the player to the menu after a loss, because a restart button alone feels punishing.",
    "Use a 60/40 split between reward and challenge beats in early levels, as and/or both work.",
  ])
    assert.deepEqual(shapeRefusals(claim), [], claim);
});

test("claimRefusals caps a claim at CLAIM_MAX characters", () => {
  const ok = "word ".repeat(60).slice(0, 300);
  assert.ok(!claimRefusals(ok).some((r) => /longer than/.test(r)));
  assert.ok(claimRefusals(`${ok}x`).some((r) => /longer than 300/.test(r)));
});
