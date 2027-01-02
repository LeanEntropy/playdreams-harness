// Task 10's browser scenario: the in-page Generate flow drives reserve → submit → poll → succeed
// against a STUB provider registered only in this scratch project (injected as ss.deps, never a live
// call — $0). The stub reuses Omni's real, pure estimateCost so the reserved cost the modal and the
// server agree on is the mode-table figure; only the network calls (submit/poll/fetchResult) are
// faked, and the extraction seam is a no-op so no ffmpeg is needed. The phase's `steps`/`expect` run
// in the browser; `fixture` and `ssDeps` run in the scenario's own node process.
import { writeFileSync } from "node:fs";
import { makeScratchRepo } from "./sprite-studio-fixture.mjs";
import { estimateCost, info } from "./video-providers/omni.mjs";

// A stub video provider: submit accepts, the first poll is still running (no progress → the UI shows
// an indeterminate bar), the second reports success. `info` and `estimateCost` are Omni's own (pure,
// no network) so the offerable models/modes and the reserved price are the real ones; only the
// network calls are faked.
// The stub consumes no frames, so its models declare no conditioning: the route then skips resolving
// a primary reference image the scratch subject does not have.
const STUB_INFO = { ...info, models: info.models.map(({ conditioning: _c, ...m }) => m) };

function stubProvider() {
  const state = { polls: 0 };
  return {
    info: STUB_INFO,
    estimateCost,
    async submit() {
      return {
        providerJobId: "prov-1",
        submittedAt: new Date().toISOString(),
        providerState: "processing",
      };
    },
    async poll() {
      state.polls += 1;
      return state.polls < 2
        ? {
            state: "running",
            progress: null,
            billing: { status: "unknown", usd: null },
            error: null,
            raw: {},
          }
        : {
            state: "succeeded",
            progress: null,
            billing: { status: "charged", usd: null },
            error: null,
            raw: { url: "u" },
          };
    },
    async fetchResult(_id, dest) {
      writeFileSync(dest, "MP4BYTES");
      return {
        bytes: 8,
        sha256: "x",
        mimeType: "video/mp4",
        durationSec: 8,
        width: 1280,
        height: 720,
      };
    },
    async cancel() {
      return { ok: false };
    },
  };
}

// Injected into the running server for this scenario only: the stub provider, a no-op transport, a
// no-op extraction seam (the finished clip need not really extract here), and a brisk poll cadence.
const ssDeps = () => ({
  provider: stubProvider(),
  providerCtx: { fetch: () => {}, apiKey: "k" },
  importFn: async () => ({ ok: true, extracted: true }),
  driveOpts: { delayMs: 150 },
});

export const T10_SCENARIOS = {
  "t10-generate": {
    fixture: (dir) => makeScratchRepo(dir, { count: 8, size: 96 }),
    phases: () => [
      {
        label: "t10-generate",
        path: "/art-studio",
        wait: "#upload-form",
        ssDeps: ssDeps(),
        steps: [
          () => {
            ss.$('#upload-form [name="characterId"]').value = "hero";
            ss.$('#upload-form [name="actionId"]').value = "walk";
          },
          async () => {
            ss.$("#gen-open").click();
            await ss.until(() => ss.$(".gen-modal"));
          },
          () => {
            ss.$("#gen-prompt").value = "a hero walks";
            // The modal shows the reserved cost and the read-only magenta suffix BEFORE commit.
            window.genCost = ss.$("#gen-cost").textContent;
            window.genSuffix = ss.$("#gen-suffix").textContent;
          },
          async () => {
            ss.$("#gen-submit").click();
            await ss.until(() => /succeeded/.test(ss.$("#gen-inflight")?.textContent || ""), 20000);
          },
        ],
        expect: () =>
          /^\$\d+\.\d\d$/.test(window.genCost) &&
          window.genSuffix.includes("#FF00FF") &&
          document.querySelectorAll(".gen-take").length >= 1 &&
          /succeeded/.test(ss.$("#gen-inflight").textContent),
      },
    ],
  },
};
