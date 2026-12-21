// Task 16's browser scenario, split out to keep sprite-studio-scenarios.mjs under the 300-line cap
// (merged there via ...T16_SCENARIOS). It drives the loop-window sliders, an fps cadence and a named
// event through the real page, saves, approves and builds the sheet, then asserts the neutral sheet
// carries the resulting stride and the event bound to a play-order position.
import { makeScratchRepo } from "./sprite-studio-fixture.mjs";

// Local copies of the two constants (scenarios.mjs imports THIS file, so importing back would be a
// cycle); they match sprite-studio-scenarios.mjs exactly.
const TAKE_PATH = "/art-studio?take=hero/walk/t-001";
const FRAMES_READY = "#strip .cell img[src^='blob:']";

export const T16_SCENARIOS = {
  "t16-window-events": {
    fixture: (dir) => makeScratchRepo(dir, { count: 16, size: 96 }),
    phases: () => [
      {
        label: "t16-window-events",
        path: TAKE_PATH,
        wait: FRAMES_READY,
        steps: [
          // Loop-in / loop-out sliders choose the window (step 1): frames 2..10.
          () => {
            ss.setRange("loop-in", 2);
            ss.setRange("loop-out", 10);
          },
          () => {
            window.windowOrder = ss.orderText();
          },
          // The "every 2nd" cadence thins the window to a stride of 2.
          () => ss.$('[data-cadence="2"]').click(),
          () => {
            window.cadenceOrder = ss.orderText();
          },
          // Name an event and bind it to play-order position 2 (1-based field -> pos 1).
          () => {
            ss.$("#event-name").value = "hit";
            ss.$("#event-pos").value = "2";
            ss.$("#event-add").click();
          },
          async () => {
            ss.$("#save").click();
            await ss.until(() => !ss.$("#unsaved"));
            ss.$("#approve-clean").click();
            await ss.until(() => !ss.$("#build-sheet").disabled);
            ss.$("#build-sheet").click();
            await ss.until(() => ss.$("#sheet-img").src.startsWith("blob:"));
          },
        ],
        expect: () => {
          const meta = JSON.parse(ss.$("#sheet-json").textContent);
          return (
            window.windowOrder === "2,3,4,5,6,7,8,9,10" &&
            window.cadenceOrder === "2,4,6,8,10" &&
            meta.stride === 2 &&
            meta.order.join() === "0,1,2,3,4" &&
            meta.events.length === 1 &&
            meta.events[0].name === "hit" &&
            meta.events[0].pos === 1
          );
        },
      },
    ],
  },
};
