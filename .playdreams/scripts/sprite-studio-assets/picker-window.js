// The loop window, the fps cadence and the named events — three controls over the ONE play order.
// The loop-in / loop-out sliders and the cadence buttons both build the order through selectWindow
// (state); a cadence additionally retimes fps against the take's measured source rate. Events add to
// / remove from the settled order. Registers like every other workspace control — one EXTENSIONS
// entry, wired before first paint; markup comes from picker-view.js, mutations from picker-state.js.
import { $, EXTENSIONS, update } from "./picker-page.js";
import { addEvent, FPS_MIN, removeEvent, selectWindow, setFps } from "./picker-state.js";
import { renderEventItems } from "./picker-view.js";

// Both slider values, low-to-high (a crossed pair is tolerated by selectWindow too).
function windowBounds(page) {
  let loopIn = Number.parseInt($(page, "#loop-in").value, 10);
  let loopOut = Number.parseInt($(page, "#loop-out").value, 10);
  if (loopIn > loopOut) [loopIn, loopOut] = [loopOut, loopIn];
  return { loopIn, loopOut };
}

function applyWindow(page, step) {
  const { loopIn, loopOut } = windowBounds(page);
  let next = selectWindow(page.picker, { loopIn, loopOut, step });
  // A cadence is measured against the source rate: every Nth source frame plays back at sourceFps/N,
  // so the clip stays true-speed. The raw slider (step 1) leaves the playback fps alone.
  if (step > 1 && page.take.sourceFps)
    next = setFps(next, Math.max(FPS_MIN, Math.round(page.take.sourceFps / step)));
  update(page, next);
}

function addFromForm(page) {
  const name = $(page, "#event-name").value.trim();
  const pos = Number.parseInt($(page, "#event-pos").value, 10) - 1; // 1-based field -> 0-based pos
  const next = addEvent(page.picker, { name, pos });
  if (next !== page.picker) $(page, "#event-name").value = "";
  update(page, next);
}

function syncControls(page) {
  $(page, "#v-loop-in").textContent = $(page, "#loop-in").value;
  $(page, "#v-loop-out").textContent = $(page, "#loop-out").value;
  const len = page.picker.order.length;
  const posEl = $(page, "#event-pos");
  posEl.max = String(Math.max(1, len));
  if (Number(posEl.value) > len) posEl.value = String(Math.max(1, len));
  $(page, "#event-add").disabled = len === 0;
  $(page, "#events-list").innerHTML = renderEventItems(page.picker.events);
}

EXTENSIONS.push((page) => {
  for (const id of ["#loop-in", "#loop-out"])
    $(page, id).addEventListener("input", () => applyWindow(page, 1));
  $(page, ".cadence").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cadence]");
    if (btn) applyWindow(page, Number(btn.dataset.cadence));
  });
  $(page, "#event-add").addEventListener("click", () => addFromForm(page));
  $(page, "#events-list").addEventListener("click", (e) => {
    const rm = e.target.closest("[data-ev-remove]");
    if (rm) update(page, removeEvent(page.picker, Number(rm.dataset.evRemove)));
  });
  page.onUpdate.push(syncControls);
});
