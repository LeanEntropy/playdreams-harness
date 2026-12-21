// Live playback: one requestAnimationFrame loop per open picker, stopped when the view closes.
import { $, EXTENSIONS, update } from "./picker-page.js";
import { frameAt, MIN_FRAMES, playbackOrder, setFps, setPingpong } from "./picker-state.js";
import { mediaBlobUrl, resolvedBlobUrl } from "./ss-common.js";

function showPlayback(page) {
  const { fps, pingpong, order } = page.picker;
  $(page, "#rng-fps").value = String(fps);
  $(page, "#v-fps").textContent = `${fps} FPS`;
  $(page, "#pingpong").checked = pingpong;
  const len = playbackOrder(page.picker).length;
  $(page, "#pb-sum").textContent = pingpong && order.length > 1 ? `${order.length} -> ${len} frames` : "";
}

function tick(page, now) {
  if (page.closed) return;
  const dt = page.last ? now - page.last : 0;
  page.last = now;
  if (page.playing) page.elapsed += dt;
  const seq = playbackOrder(page.picker);
  const ready = page.picker.order.length >= MIN_FRAMES;
  const img = $(page, "#live-img");
  img.hidden = !ready;
  $(page, "#live-empty").hidden = ready;
  const pos = ready ? frameAt(seq.length, page.elapsed, page.picker.fps) : -1;
  $(page, "#live-pos").textContent = String(pos + 1);
  $(page, "#live-len").textContent = String(ready ? seq.length : 0);
  if (ready) {
    const url = page.take.frames[seq[pos] - 1].url;
    const src = resolvedBlobUrl(url);
    if (src && img.src !== src) img.src = src;
    else if (!src) mediaBlobUrl(url).catch(() => {});
  }
  requestAnimationFrame((t) => tick(page, t));
}

EXTENSIONS.push((page) => {
  page.playing = true;
  page.elapsed = 0;
  page.last = 0;
  $(page, "#rng-fps").addEventListener("input", (e) => update(page, setFps(page.picker, Number(e.target.value))));
  $(page, "#pingpong").addEventListener("change", (e) => update(page, setPingpong(page.picker, e.target.checked)));
  $(page, "#play").addEventListener("click", (e) => {
    page.playing = !page.playing;
    e.target.textContent = page.playing ? "Pause" : "Play";
  });
  page.onUpdate.push(showPlayback);
  requestAnimationFrame((t) => tick(page, t));
});
