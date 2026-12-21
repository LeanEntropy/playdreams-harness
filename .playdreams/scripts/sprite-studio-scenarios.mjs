// Every picker task's browser scenario, as code. A scenario builds its fixture and returns phases;
// a phase opens one page in a fresh browser and runs page functions (serialized with toString, so
// they are real, linted code) or file-input steps, then one expectation. Phases share the fixture,
// so a later phase sees what an earlier one saved. Tasks 2–5 add entries.
import { join } from "node:path";
import { makeClip, makeScratchRepo } from "./sprite-studio-fixture.mjs";
import { CLIP_SCENARIOS } from "./sprite-studio-scenarios-clip.mjs";
import { T10_SCENARIOS } from "./sprite-studio-scenarios-t10.mjs";
import { T16_SCENARIOS } from "./sprite-studio-scenarios-t16.mjs";

export { installHelpers } from "./sprite-studio-scenario-helpers.mjs";

export const TAKE_PATH = "/art-studio?take=hero/walk/t-001";
const FRAMES_READY = "#strip .cell img[src^='blob:']";

export const SCENARIOS = {
  ...CLIP_SCENARIOS,
  ...T10_SCENARIOS,
  ...T16_SCENARIOS,
  "t1-pick": {
    fixture: (dir) => makeScratchRepo(dir, { count: 16, size: 96 }),
    phases: () => [
      {
        label: "t1-clips",
        path: "/art-studio",
        wait: ".tile img[src^='blob:']",
        // Prove the owner-visible flow: the list shows one clip, and CLICKING it opens the picker.
        steps: [
          async () => {
            document.querySelector(".tile").click();
            await ss.until(() => document.querySelector("#strip .cell img[src^='blob:']"));
          },
        ],
        expect: () =>
          new URLSearchParams(location.search).get("take") === "hero/walk/t-001" &&
          document.getElementById("strip") !== null &&
          document.querySelectorAll("#strip .cell").length === 16,
      },
      {
        label: "t1-pick",
        path: TAKE_PATH,
        wait: FRAMES_READY,
        steps: [
          () => ss.pick([5, 2, 9, 3]),
          () => ss.seqTool(3, '[data-move="-1"]'),
          () => ss.seqTool(0, "[data-hold]"),
          () => ss.pick([2]),
          () => ss.$('#strip [data-index="12"]').click(),
          () => ss.pick([12]),
        ],
        expect: () =>
          ss.orderText() === "5,5,3,9" &&
          document.querySelectorAll("#strip .cell").length === 16 &&
          document.getElementById("focus-n").textContent === "12" &&
          document.getElementById("focus-img").src.startsWith("blob:"),
      },
    ],
  },
  "t2-play-save": {
    fixture: (dir) => makeScratchRepo(dir, { count: 16, size: 96 }),
    phases: () => [
      {
        label: "t2-playing",
        path: TAKE_PATH,
        wait: FRAMES_READY,
        steps: [
          () => ss.pick([1, 5, 9, 13]),
          () => ss.seqTool(1, "[data-hold]"),
          () => ss.setRange("rng-fps", 6),
          () => ss.$("#pingpong").click(),
          async () => {
            window.seen = new Set();
            for (let i = 0; i < 24; i++) {
              window.seen.add(ss.$("#live-pos").textContent);
              await ss.sleep(60);
            }
          },
          async () => {
            ss.$("#save").click();
            await ss.until(() => !ss.$("#unsaved"));
          },
        ],
        expect: () =>
          ss.$("#live-len").textContent === "8" &&
          window.seen.size >= 6 &&
          ss.$("#v-fps").textContent === "6 FPS" &&
          ss.$("#live-img").src.startsWith("blob:") &&
          /saved/.test(ss.$("#save-state").textContent),
      },
      {
        label: "t2-restored",
        path: TAKE_PATH,
        wait: "#seq [data-pos] img[src^='blob:']",
        expect: () =>
          ss.orderText() === "1,5,5,9,13" &&
          ss.$("#v-fps").textContent === "6 FPS" &&
          ss.$("#pingpong").checked &&
          !ss.$("#unsaved"),
      },
    ],
  },
  "t4-sheet": {
    fixture: (dir) => makeScratchRepo(dir, { count: 16, size: 96 }),
    phases: () => [
      {
        label: "t4-sheet",
        path: TAKE_PATH,
        wait: FRAMES_READY,
        steps: [
          () => ss.pick([2, 6, 10, 14]),
          () => ss.seqTool(0, "[data-hold]"),
          () => ss.setRange("rng-fps", 8),
          async () => {
            ss.$("#save").click();
            await ss.until(() => !ss.$("#unsaved"));
            window.buildLockedBeforeApproval = ss.$("#build-sheet").disabled;
            ss.$("#approve-clean").click();
            await ss.until(() => !ss.$("#build-sheet").disabled);
            ss.$("#build-sheet").click();
            await ss.until(() => ss.$("#sheet-img").src.startsWith("blob:"));
          },
        ],
        expect: () => {
          const meta = JSON.parse(ss.$("#sheet-json").textContent);
          return (
            window.buildLockedBeforeApproval &&
            meta.format === "sprite-studio-neutral" &&
            meta.formatVersion === 1 &&
            meta.frames.map((f) => f.sourceFrame).join() === "2,6,10,14" &&
            meta.order.join() === "0,0,1,2,3" &&
            meta.texture.padding === 2 &&
            meta.provenance.matteVerdict === "keyed-accepted" &&
            /^4 cells · 5 in order · 2×2 · 202×202 px/.test(ss.$("#sheet-sum").textContent)
          );
        },
      },
    ],
  },
  "t3-upload": {
    fixture: (dir) => ({
      ...makeScratchRepo(dir, { count: 8, size: 96 }),
      clip: makeClip(join(dir, "jump.mp4")),
    }),
    phases: (ctx) => [
      {
        label: "t3-uploaded",
        path: "/art-studio",
        wait: "#upload-form",
        steps: [
          () => {
            ss.$('#upload-form input[name="actionId"]').value = "jump";
          },
          { setFiles: { selector: "#clip-file", files: [ctx.clip] } },
          async () => {
            ss.$('#upload-form button[type="submit"]').click();
            await ss.until(() => location.search.includes("take=hero/jump/t-001"), 60000);
            await ss.until(
              () => document.querySelectorAll("#strip .cell img[src^='blob:']").length > 5,
              20000,
            );
          },
        ],
        expect: () =>
          location.search.includes("take=hero/jump/t-001") &&
          document.querySelectorAll("#strip .cell").length >= 11,
      },
    ],
  },
  "t5-godot": {
    fixture: (dir) => makeScratchRepo(dir, { count: 16, size: 96 }),
    phases: (ctx) => [
      {
        label: "t5-exported",
        path: TAKE_PATH,
        wait: FRAMES_READY,
        steps: [
          () => ss.pick([1, 4, 7, 10, 13]),
          () => ss.seqTool(2, "[data-hold]"),
          () => ss.setRange("rng-fps", 8),
          async () => {
            ss.$("#save").click();
            await ss.until(() => !ss.$("#unsaved"));
            ss.$("#approve-clean").click();
            await ss.until(() => !ss.$("#build-sheet").disabled);
            ss.$("#build-sheet").click();
            await ss.until(() => !ss.$("#export-godot").disabled);
            ss.$("#export-godot").click();
            await ss.until(() => ss.$("#export-result").textContent.length > 0);
          },
        ],
        expect: () =>
          /hero\.tres/.test(ss.$("#export-result").textContent) &&
          /walk: 6 frames, 8 fps, loop, offset/.test(ss.$("#export-result").textContent),
      },
      {
        label: "t5-stale-tab",
        path: TAKE_PATH,
        wait: "#seq [data-pos] img[src^='blob:']",
        steps: [
          async () => {
            await ss.until(() => !ss.$("#export-godot").disabled);
            // Another tab writes first: rebuild the sheet at the current revision, behind this page's back.
            const headers = { "X-Sprite-Studio-Token": sessionStorage.getItem("ssToken") };
            const { rev } = await (
              await fetch("/api/art-studio/frames/hero/walk/t-001", { headers })
            ).json();
            await fetch("/api/art-studio/sheet/hero/walk", {
              method: "POST",
              headers: { ...headers, "Content-Type": "application/json", "If-Match": String(rev) },
              body: "{}",
            });
            ss.$("#export-godot").click();
            await ss.until(() => ss.$("#export-result").textContent.length > 0);
          },
        ],
        expect: () =>
          /another tab/.test(ss.$("#export-result").textContent) &&
          /another tab/.test(ss.$("#save-state").textContent),
      },
      {
        node: [
          "sprite-studio-godot-proof.mjs",
          "--repo",
          ctx.repo,
          "--character",
          "hero",
          "--action",
          "walk",
        ],
      },
    ],
  },
  "t8-stride": {
    fixture: (dir) => makeScratchRepo(dir, { count: 16, size: 96 }),
    phases: () => [
      {
        label: "t8-stride",
        path: TAKE_PATH,
        wait: FRAMES_READY,
        steps: [
          () => {
            ss.$("#stride-start").value = "2";
            ss.$("#stride-skip").value = "1";
          },
          () => ss.$("#stride-select").click(),
          // The stride is a SEED, not a lock: capture it, then hand-edit exactly as before.
          () => {
            window.strideOrder = ss.orderText();
          },
          () => ss.seqTool(0, "[data-remove]"),
          () => ss.pick([3]),
        ],
        expect: () =>
          window.strideOrder === "2,4,6,8,10,12,14,16" &&
          ss.orderText() === "4,6,8,10,12,14,16,3" &&
          document.querySelectorAll("#strip .cell").length === 16,
      },
    ],
  },
  "t7-progress": {
    // A heavier 5 s clip so the windowed clean pass is long enough that the 800ms
    // status poller samples a mid-import raw/clean readout before the take opens.
    fixture: (dir) => ({
      ...makeScratchRepo(dir, { count: 8, size: 96 }),
      clip: makeClip(join(dir, "run.mp4"), { dur: 5, size: 288, fps: 12 }),
    }),
    phases: (ctx) => [
      {
        label: "t7-progress",
        path: "/art-studio",
        wait: "#upload-form",
        steps: [
          () => {
            ss.$('#upload-form input[name="actionId"]').value = "run";
          },
          { setFiles: { selector: "#clip-file", files: [ctx.clip] } },
          async () => {
            window.sawProgress = false;
            ss.$('#upload-form button[type="submit"]').click();
            // Catch the mid-import readout: raw/clean counts render while extracting.
            await ss.until(() => {
              if (/raw \d+\/\d+ · clean \d+\/\d+/.test(ss.$("#upload-state").textContent))
                window.sawProgress = true;
              return location.search.includes("take=hero/run/t-001");
            }, 120000);
            await ss.until(
              () => document.querySelectorAll("#strip .cell img[src^='blob:']").length > 5,
              20000,
            );
          },
        ],
        expect: () =>
          window.sawProgress &&
          location.search.includes("take=hero/run/t-001") &&
          document.querySelectorAll("#strip .cell").length >= 40,
      },
    ],
  },
};
