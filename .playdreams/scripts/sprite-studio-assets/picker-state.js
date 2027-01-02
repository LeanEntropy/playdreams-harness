// The picker's selection as pure data. `order` is the ONE ordered list of clean-frame numbers the
// animation plays; it may repeat a frame (a hold). No DOM, no fetch; nothing mutates its input, and
// an invalid argument returns the same state object.
export const MIN_FRAMES = 2;
export const FPS_MIN = 1;
export const FPS_MAX = 60;
export const DEFAULT_FPS = 12;

// `stride` records the frame STEP that produced the order (1 = every consecutive frame) and `events`
// are named markers bound to POSITIONS in the play order; both ride into the neutral sheet, so both
// are part of what a save preserves and what makes the picker dirty.
export const selectionKey = ({ order, fps, pingpong, stride, events }) =>
  JSON.stringify([order, fps, pingpong, stride, events]);

// The same shape the neutral contract enforces (sprite-studio-neutral.mjs EVENT_NAME) — duplicated
// here because that server module cannot be imported into the browser bundle. Keep the two identical.
export const EVENT_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const okEvent = (order, e) =>
  e && EVENT_NAME.test(e.name) && Number.isInteger(e.pos) && e.pos >= 0 && e.pos < order.length;

export function newPicker({ frameCount, saved = null }) {
  const usable = Boolean(saved) && !saved.stale;
  const order = usable ? saved.frames.filter((n) => Number.isInteger(n) && n >= 1 && n <= frameCount) : [];
  const state = {
    frameCount,
    order,
    fps: usable ? saved.fps : DEFAULT_FPS,
    pingpong: usable ? saved.pingpong : false,
    stride: usable && Number.isInteger(saved.stride) && saved.stride >= 1 ? saved.stride : 1,
    events: usable && Array.isArray(saved.events) ? saved.events.filter((e) => okEvent(order, e)).map((e) => ({ name: e.name, pos: e.pos })) : [],
  };
  return { ...state, savedKey: usable ? selectionKey(state) : null, savedAt: usable ? saved.savedAt : null };
}

export const setFps = (state, fps) =>
  Number.isFinite(fps) ? { ...state, fps: Math.max(FPS_MIN, Math.min(FPS_MAX, Math.round(fps))) } : state;
export const setPingpong = (state, on) => (typeof on === "boolean" ? { ...state, pingpong: on } : state);

// The sequence the sheet bakes: forward, then back EXCLUDING both endpoints (N -> 2N-2), the same
// arithmetic as jen-frames-register.mjs pingPongOrder — a test holds them equal.
export const playbackOrder = ({ order, pingpong }) => (pingpong ? [...order, ...order.slice(1, -1).reverse()] : [...order]);
export const frameAt = (length, elapsedMs, fps) => (length > 0 ? Math.floor((elapsedMs * fps) / 1000) % length : 0);

/** Unsaved work: differs from the last save, or frames picked with no save at all. */
export const isDirty = (state) => (state.savedKey === null ? state.order.length > 0 : selectionKey(state) !== state.savedKey);
export const markSaved = (state, savedAt) => ({ ...state, savedKey: selectionKey(state), savedAt });

const isFrame = (s, n) => Number.isInteger(n) && n >= 1 && n <= s.frameCount;
const isPos = (s, p) => Number.isInteger(p) && p >= 0 && p < s.order.length;

// A per-position hand edit rewrites the order, so the uniform cadence no longer describes it (stride
// falls back to 1) and any position-bound event would be misplaced by the shift (events clear). Only
// setFps / setPingpong / add|removeEvent, which leave the order alone, keep the current events.
const withOrder = (state, order, stride = 1) => ({ ...state, order, stride, events: [] });

/** Unpicked: insert at its SOURCE position — before the first picked frame that comes later in the
 *  clip (1, 3 + 2 -> 1, 2, 3), else at the end. Picked: drop every copy, so one click undoes a pick.
 *  Deliberate reordering stays a drag / move. */
export function toggleFrame(state, n) {
  if (!isFrame(state, n)) return state;
  if (state.order.includes(n)) return withOrder(state, state.order.filter((x) => x !== n));
  const at = state.order.findIndex((x) => x > n);
  const order = [...state.order];
  order.splice(at < 0 ? order.length : at, 0, n);
  return withOrder(state, order);
}

export function holdAt(state, pos) {
  if (!isPos(state, pos)) return state;
  const order = [...state.order];
  order.splice(pos + 1, 0, order[pos]);
  return withOrder(state, order);
}

export function removeAt(state, pos) {
  if (!isPos(state, pos)) return state;
  return withOrder(state, state.order.filter((_, i) => i !== pos));
}

export function moveFrame(state, from, to) {
  if (!isPos(state, from) || !Number.isInteger(to)) return state;
  const order = [...state.order];
  const [n] = order.splice(from, 1);
  order.splice(Math.max(0, Math.min(order.length, to)), 0, n);
  return withOrder(state, order);
}

export const selectAll = (state) => withOrder(state, Array.from({ length: state.frameCount }, (_, i) => i + 1), 1);
export const clearFrames = (state) => withOrder(state, [], 1);

// The ONE order-building core: fill the order over the window [loopIn, loopOut] (1-based inclusive,
// clamped into the clip, crossed bounds tolerated) at `step`. It RECORDS the step as the stride and,
// like every bulk set, replaces the order and leaves fps/pingpong/savedKey untouched. The loop-in /
// loop-out sliders drive it at step 1; the cadence buttons drive it at step N.
export function selectWindow(state, { loopIn, loopOut, step } = {}) {
  const n = state.frameCount;
  let inF = Math.max(1, Math.min(Number.isInteger(loopIn) ? loopIn : 1, n));
  let outF = Math.max(1, Math.min(Number.isInteger(loopOut) ? loopOut : n, n));
  if (outF < inF) [inF, outF] = [outF, inF];
  const st = Number.isInteger(step) && step > 0 ? step : 1;
  const order = [];
  for (let f = inF; f <= outF; f += st) order.push(f);
  return withOrder(state, order, st);
}

// Seed the play order from a frame-index stride: start, start+step, … to the clip end, step = skip+1
// (skip 0 -> every frame, skip 1 -> every other). A non-whole start/skip falls back to 1 / step 1.
// It is the whole-clip window of selectWindow — one order model, no second control — recording the
// same `stride` the fps-cadence does. fps is left untouched (the raw skip, unlike the cadence).
export function selectStride(state, { start, skip } = {}) {
  const step = Number.isInteger(skip) && skip > 0 ? skip + 1 : 1;
  const first = Math.max(1, Math.min(Number.isInteger(start) ? start : 1, state.frameCount));
  return selectWindow(state, { loopIn: first, loopOut: state.frameCount, step });
}

// A named event bound to a POSITION in the play order (0-based, holds included). An out-of-range
// position or a bad name is REFUSED (returns the state unchanged) — never clamped into range. Adding
// or removing an event leaves the order and its stride alone.
export function addEvent(state, { name, pos } = {}) {
  if (typeof name !== "string" || !EVENT_NAME.test(name)) return state;
  if (!Number.isInteger(pos) || pos < 0 || pos >= state.order.length) return state;
  return { ...state, events: [...state.events, { name, pos }] };
}

export function removeEvent(state, i) {
  if (!Number.isInteger(i) || i < 0 || i >= state.events.length) return state;
  return { ...state, events: state.events.filter((_, k) => k !== i) };
}
