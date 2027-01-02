// The source-clip player's browser scenario, kept apart from sprite-studio-scenarios.mjs so that
// file stays under the 300-line cap; the two are one unit (SCENARIOS spreads CLIP_SCENARIOS in).
// The step functions are serialized to the browser with toString, so this is real, linted code.
import { join } from "node:path";
import { makeClip, makeScratchRepo } from "./sprite-studio-fixture.mjs";

export const CLIP_SCENARIOS = {
  "t6-clip": {
    // Upload a clip, open the take, and prove the source-clip player both PLAYS (currentTime climbs
    // past zero) and SEEKS (currentTime lands on a set target) — the two things Range serving exists
    // to make work. The clip is fetched with the session token and played from an object URL.
    fixture: (dir) => ({
      ...makeScratchRepo(dir, { count: 8, size: 96 }),
      clip: makeClip(join(dir, "spin.mp4")),
    }),
    phases: (ctx) => [
      {
        label: "t6-clip",
        path: "/art-studio",
        wait: "#upload-form",
        steps: [
          () => {
            ss.$('#upload-form input[name="actionId"]').value = "spin";
          },
          { setFiles: { selector: "#clip-file", files: [ctx.clip] } },
          async () => {
            ss.$('#upload-form button[type="submit"]').click();
            await ss.until(() => location.search.includes("take=hero/spin/t-001"), 60000);
            await ss.until(() => ss.$("#clip-video")?.src.startsWith("blob:"), 20000);
          },
          async () => {
            const v = ss.$("#clip-video");
            v.muted = true;
            await v.play().catch(() => {});
            await ss.until(() => v.currentTime > 0, 5000);
            window.playedTime = v.currentTime;
            v.pause();
            // Seek to a distinct target and prove currentTime lands there — the seek Range enables.
            const target = Math.min(0.4, (v.duration || 1) - 0.05);
            window.seekTarget = target;
            v.currentTime = target;
            await ss.until(() => Math.abs(v.currentTime - target) < 0.1, 5000);
            window.seekTime = v.currentTime;
          },
        ],
        expect: () =>
          location.search.includes("take=hero/spin/t-001") &&
          ss.$("#clip-video").src.startsWith("blob:") &&
          window.playedTime > 0 &&
          Math.abs(window.seekTime - window.seekTarget) < 0.15,
      },
    ],
  },
};
