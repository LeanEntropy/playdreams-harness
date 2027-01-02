// The play bar under the stage: clip, play, step, speed and loop, and the keys that work on the stage.
import { clipKey,clipRows,findClip,pickClip } from "./clips.js";

export const FPS = 30;
/** The whole frame a time is in. The nudge undoes rounding, so frame / 30 is that frame. */
export const frameOf = time=>Math.floor(time*FPS+1e-6);

/** Where one step from `time` lands, as the fraction of the clip that player.seek takes. */
export function stepFraction(time,duration,direction) {
  if (!(duration>0)) return 0;
  const frame = direction>0 ? frameOf(time)+1 : Math.ceil(time*FPS-1e-6)-1;
  return Math.max(0,Math.min(duration,frame/FPS))/duration;
}

/** The next clip that has a length, wrapping at the ends. Rest pose is -1 and never the answer unless
 *  there is nothing to play. */
export function nextClip(clips,index,direction) {
  const n = clips.length;
  for (let i=1; i<=n; i++) {
    const at = ((index<0 && direction<0 ? 0 : index)+direction*i+n*2)%n;
    if (clips[at].duration>0) return at;
  }
  return -1;
}

const arrow = d=>`<svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><path d="${d}"/></svg>`;

/** Other panes find the clip select, speed, scrubber and mode label by their order in the bar. */
export function mountTransport(bar,{clips,player,onSelect}) {
  bar.innerHTML = `<button data-local type="button" aria-label="Previous clip" title="Previous clip">${arrow("M2 2h2v10H2zM12 2v10L5 7z")}</button>
    <button data-local type="button" class="cs-play" disabled>Play</button>
    <button data-local type="button" aria-label="Next clip" title="Next clip">${arrow("M10 2h2v10h-2zM2 2v10l7-5z")}</button>
    <select data-local aria-label="Animation clip"></select><output aria-label="Clip number"></output>
    <select data-local aria-label="Playback speed"></select>
    <button data-local type="button" aria-pressed="true">Loop</button>
    <section><input data-local aria-label="Scrub" type="range" min="0" max="1" step="0.001" value="0" disabled>
    <label>Frame <input data-local aria-label="Frame" type="number" min="0" step="1" value="0" disabled></label>
    <span>0.00 / 0.00 s</span><div><small title="Only the clip moves the model. Springs are off.">Animation only</small><small class="cs-keys" title="Space plays and pauses. The arrow keys step one frame.">Space<i> play</i> · ← →<i> frame</i></small></div></section>`;
  const [select,speed] = bar.querySelectorAll("select"), [previous,play,next,loop] = bar.querySelectorAll("button");
  const [scrub,frame] = bar.querySelectorAll("input"), clock = bar.querySelector("span"), count = bar.querySelector("output");
  let time = 0, duration = 0, running = false;
  for (const {label,disabled} of clipRows(clips)) {
    const option = new Option(label);
    option.disabled = disabled;
    select.add(option);
  }
  for (const rate of [0.1,0.25,0.5,0.75,1,1.25,1.5,2]) speed.add(new Option(rate+"×",rate));
  speed.value = "1";
  const number = () => count.textContent = (select.selectedIndex || "–")+" / "+clips.length;
  const pick = (index,detail) => pickClip(select,index+1,detail);
  select.onchange = e => {
    number();
    onSelect(select.selectedIndex-1,e.detail);
    player.select(select.selectedIndex-1);
  };
  previous.onclick = () => pick(nextClip(clips,select.selectedIndex-1,-1));
  next.onclick = () => pick(nextClip(clips,select.selectedIndex-1,1));
  previous.disabled = next.disabled = nextClip(clips,-1,1)<0;
  play.onclick = () => player.toggle();
  scrub.oninput = () => player.seek(scrub.valueAsNumber);
  speed.onchange = () => player.setSpeed(Number(speed.value));
  const looping = () => loop.getAttribute("aria-pressed")==="true";
  function setLoop(on) {
    loop.setAttribute("aria-pressed",String(on));
    player.setLoop(on);
  }
  loop.onclick = () => setLoop(!looping());
  const showFrame = () => frame.value = frameOf(time);
  // Enter and leaving the field both send "change". Playback leaves the field alone until then.
  frame.onchange = () => {
    const wanted = frame.valueAsNumber;
    if (duration && Number.isFinite(wanted)) player.seek(Math.max(0,Math.min(duration,Math.round(wanted)/FPS))/duration);
    showFrame();
  };
  frame.onblur = showFrame;
  number();
  return {
    select,pick,
    update(at,length,playing) {
      time = at;
      duration = length;
      running = playing;
      play.textContent = playing ? "Pause" : "Play";
      play.disabled = scrub.disabled = frame.disabled = !duration;
      scrub.value = duration ? time/duration : 0;
      frame.max = frameOf(duration);
      if (document.activeElement!==frame) showFrame();
      clock.textContent = time.toFixed(2)+" / "+duration.toFixed(2)+" s";
      scrub.setAttribute("aria-valuetext",clock.textContent);
    },
    toggle:() => player.toggle(),
    /** What another version of the model needs to show this same moment. A comparison or crossfade
     *  runs on a clock of its own, so it ends first. */
    state() {
      player.preview(null);
      return {clip:clipKey(clips,select.selectedIndex-1),time,playing:running,speed:speed.value,loop:looping()};
    },
    /** False when the clip is not in this version, which then opens at Rest pose. */
    restore(state) {
      const index = findClip(clips,state.clip);
      speed.value = state.speed;
      speed.onchange();
      setLoop(state.loop);
      pick(index);
      if (index>=0 && duration) {
        player.seek(Math.min(1,state.time/duration));
        if (state.playing && state.time<duration) player.toggle();
      }
      return index>=0 || !state.clip;
    },
    step(direction) { if (duration) player.seek(stepFraction(time,duration,direction)); }
  };
}

/** Space and the arrows work only while the stage itself has the focus, never from a field or chat. */
export function stageKeys(canvas,bar,transport,signal) {
  const hint = bar.querySelector(".cs-keys");
  canvas.setAttribute("aria-keyshortcuts","Space ArrowLeft ArrowRight");
  canvas.addEventListener("keydown",e=>{
    if (e.target!==canvas || bar.hidden || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key===" ") { if (!e.repeat) transport.toggle(); }
    else if (e.key==="ArrowLeft") transport.step(-1);
    else if (e.key==="ArrowRight") transport.step(1);
    else return;
    e.preventDefault();
  },{signal});
  canvas.addEventListener("focus",()=>hint.toggleAttribute("data-on",true),{signal});
  canvas.addEventListener("blur",()=>hint.toggleAttribute("data-on",false),{signal});
  hint.toggleAttribute("data-on",document.activeElement===canvas);
}
