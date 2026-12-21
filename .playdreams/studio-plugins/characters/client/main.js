import { eventEditor } from "./events.js";
import { sketchfab } from "./sketchfab.js";
import { outfit } from "./tint.js";
import { rigPane } from "./rig.js";
import { showBudget } from "./budget.js";
import { sourcesPane,editSummary } from "./sources.js";
import { viewerResize, css as resizeCss } from "./resize.js";
import { DEFAULT_PARTS_PALETTE } from "./segment.js";

export async function mount({ root, apiFetch, fetchModel }) {
  const style = document.createElement("style");
  style.textContent = `
    .cs-stage {--clay:var(--accent);--edge:var(--line);--base:var(--surface);container-type:inline-size}
    .cs-stage h2 {margin:0;font-size:18px;font-weight:600;color:var(--ink)}
    .cs-stage .screen-head {flex-wrap:wrap}
    .cs-settings[open] summary.btn {background:var(--accent);color:var(--on-accent)}
    .cs-destination {display:flex;align-items:center;gap:12px 30px;flex-wrap:wrap;padding:10px 14px;
      background:var(--surface);margin-bottom:12px;font-size:13px}
    .cs-destination[hidden] {display:none}
    .cs-destination b,.cs-destination code {display:block;color:var(--ink);overflow-wrap:anywhere}
    .cs-destination small {margin-left:auto;font-size:12px}
    .cs-destination {color:var(--dim)}
    .cs-palette {flex-basis:100%;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center}
    .cs-palette label {display:flex;gap:4px;align-items:center}
    .cs-empty {min-height:54vh;display:grid;place-content:center;justify-items:center;text-align:center;padding:24px;
      background:radial-gradient(color-mix(in srgb,var(--dim) 19%,transparent) 1px, transparent 1px) center / 20px 20px}
    .cs-empty svg {width:112px;color:var(--clay);margin-bottom:20px}
    .cs-empty p {font:15px/1.6 "Hanken Grotesk",system-ui,sans-serif;color:var(--dim);margin:8px auto;max-width:40ch}
  `;
  root.replaceChildren(style);
  const stage = document.createElement("section");
  stage.className = "cs-stage";
  stage.innerHTML = `<header class="screen-head"><h1 class="screen-title">3D Character Studio</h1>
      <p class="screen-sub">Character library</p>
      <div class="ph-actions"><details class="cs-settings"><summary class="btn" aria-controls="cs-project">Settings</summary></details></div></header>
    <div id="cs-project" class="cs-destination" hidden role="status">
      <div>Game project engine<b></b></div><div>Export path<code></code></div><small>Publishing disabled</small>
      <fieldset class="cs-palette"><legend>Auto-parts colour priors</legend></fieldset>
      <label class="cs-jobs" hidden><input data-action="char_settings_jobs" type="checkbox"> Local Blender jobs <small></small></label>
    </div>
    <div class="cs-empty" role="status">
    <svg aria-hidden="true" viewBox="0 0 120 120" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
      <path d="M60 6 108 33V87L60 114 12 87V33Z" opacity=".28" fill="currentColor" fill-opacity=".12"/>
      <path d="M12 33 60 60 108 33M60 60V114" opacity=".35" stroke-dasharray="4 5"/>
      <ellipse cx="60" cy="86" rx="33" ry="10" opacity=".6"/>
      <circle cx="60" cy="39" r="14" fill="var(--base)"/>
      <path d="M34 81Q35 59 60 59T86 81Q60 91 34 81Z" fill="var(--base)"/>
    </svg><h2>Opening library…</h2><p></p></div>`;
  root.append(stage);
  const openSearch=sketchfab(stage,apiFetch);
  const panel = stage.querySelector(".cs-destination");
  const settings = stage.querySelector(".cs-settings");
  let request = 0;
  settings.ontoggle = async () => {
    const current = ++request;
    panel.hidden = !settings.open;
    if (panel.hidden) return;
    const engine = panel.querySelector("b"), path = panel.querySelector("code");
    engine.textContent = path.textContent = "Loading...";
    try {
      const data = await apiFetch("plugin/characters/settings");
      if (current !== request) return;
      engine.textContent = data.engine ?? "Undetected";
      path.textContent = data.exportPath ?? "Not configured";
      paletteEditor(panel.querySelector(".cs-palette"),data);
      jobsToggle(panel.querySelector(".cs-jobs"),data);
    } catch {
      if (current === request) engine.textContent = path.textContent = "Unavailable";
    }
  };
  // Shown only when the host found Blender. Off by default; saved through the fenced POST settings.
  function jobsToggle(label,data) {
    const input=label.querySelector("input"), note=label.querySelector("small"), jobs=data.jobs;
    label.hidden=!jobs?.blender;
    if (label.hidden) return;
    const old=jobs.reason==="needs-node-22.13";
    input.checked=jobs.enabled===true;
    input.disabled=old || !data.generation;
    note.textContent=old?"Needs Node 22.13+":jobs.enabled?"On":"Off";
    input.onchange=async()=>{
      input.disabled=true;
      try {
        const result=await apiFetch("plugin/characters/settings",{method:"POST",generation:data.generation,body:{jobs:input.checked},keyed:true});
        if (typeof result?.jobs!=="boolean") throw Error();
        input.checked=result.jobs;
        note.textContent=result.jobs?"On":"Off";
      } catch { input.checked=!input.checked; note.textContent="Save failed. Reload and retry."; }
      finally { input.disabled=false; }
    };
  }
  // Edits the project's seg-1 colour priors. Saved through the generation-fenced POST settings.
  function paletteEditor(box,data) {
    box.replaceChildren(Object.assign(document.createElement("legend"),{textContent:"Auto-parts colour priors"}));
    const inputs=[];
    function rows(palette) {
      for (const label of box.querySelectorAll("label")) label.remove();
      inputs.length=0;
      for (const {part,hex} of palette) {
        const label=document.createElement("label"), input=document.createElement("input");
        input.type="color";
        input.value=hex;
        input.dataset.part=part;
        label.append(part,input);
        inputs.push(input);
        box.insertBefore(label,save);
      }
    }
    const save=document.createElement("button"), reset=document.createElement("button"), note=document.createElement("small");
    save.type=reset.type="button";
    save.textContent="Save colours";
    reset.textContent="Use defaults";
    save.disabled=reset.disabled=!data.generation;
    box.append(save,reset,note);
    rows(data.autoPartsPalette ?? DEFAULT_PARTS_PALETTE);
    reset.onclick=()=>rows(DEFAULT_PARTS_PALETTE);
    save.onclick=async()=>{
      save.disabled=true;
      try {
        const autoPartsPalette=inputs.map(i=>({part:i.dataset.part,hex:i.value.toLowerCase()}));
        const result=await apiFetch("plugin/characters/settings",{method:"POST",generation:data.generation,body:{autoPartsPalette},keyed:true});
        if (!result?.autoPartsPalette) throw Error();
        note.textContent="Saved. Reopen Parts to use them.";
      } catch { note.textContent="Save failed. Reload and retry."; }
      finally { save.disabled=false; }
    };
    if (!data.generation) note.textContent="Read only";
  }
  const title = stage.querySelector("h2");
  const detail = stage.querySelector(".cs-empty p");
  try {
    const { characters, skipped } = await apiFetch("plugin/characters/library");
    stage.querySelector(".screen-sub").textContent = "Library · " + characters.length;
    if (characters.length) return showLibrary(stage,characters,skipped,apiFetch,fetchModel,openSearch);
    if (skipped) throw new Error("Unreadable records");
    title.textContent = "No characters yet";
    detail.textContent = "Characters added to this project will appear here.";
  } catch (error) {
    title.textContent = "Library unavailable";
    detail.textContent = error.code === "NO_SESSION"
      ? "Ask Jen to open Art Studio again to start a session."
      : "Check your studio connection and reload this page.";
  }
}

function showLibrary(stage, characters, skipped, apiFetch, fetchModel, openSearch) {
  const layout = document.createElement("div");
  layout.className = "cs-layout";
  layout.innerHTML = `<style>
    .cs-layout {display:grid;grid-template-columns:222px minmax(0,var(--cs-view-w,600px)) minmax(310px,1fr);gap:12px;font-size:14px;line-height:1.5}
    .cs-layout article {padding:12px 14px;background:var(--panel);border-left:1px solid var(--line)}
    .cs-layout input,.cs-layout button {display:block;width:100%;color:inherit;background:var(--surface);
      border:1px solid var(--edge);border-radius:8px;padding:7px 10px;font:inherit;box-sizing:border-box}
    .cs-layout button {display:flex;align-items:center;text-align:left;gap:11px;cursor:pointer;margin-top:10px}
    .cs-layout button:hover,.cs-layout button[aria-pressed=true] {border-color:var(--accent);background:var(--clay-tint)}
    .cs-layout img {background:var(--raise);object-fit:contain;border-radius:7px}
    .cs-layout small,.cs-layout strong {display:block}
    .cs-layout small,.cs-layout p {color:var(--dim)}
    .cs-layout strong {font:12px/1.8 var(--mono);color:var(--clay)}
    .cs-layout aside details {margin-top:8px;font-size:12px;color:var(--dim)}
    .cs-layout aside summary {cursor:pointer}
    .cs-layout aside select {width:100%;margin-top:5px;padding:5px;color:var(--ink);background:var(--base);border:1px solid var(--edge);border-radius:6px}
    .cs-layout aside button {padding:7px;gap:8px;line-height:1.35;overflow-wrap:anywhere}
    .cs-layout aside small {font-size:11px}
    .cs-layout aside strong {display:inline-block;font:600 11px "Hanken Grotesk",system-ui,sans-serif;padding:2px 6px;border-radius:5px;margin:3px 0;
      background:color-mix(in srgb,var(--clay) 13%,transparent)}
    .cs-layout aside img {flex:none}
    .cs-layout canvas {position:absolute;inset:0;width:100%;height:100%;cursor:grab}
    .cs-layout figcaption {position:absolute;bottom:12px;left:12px;right:12px;max-width:fit-content;
      background:#161920e6;color:white;padding:6px 12px;border-radius:9px;font-size:13px}
    .cs-layout figcaption button {color:var(--ink);justify-content:center}
    .cs-layout figure {position:relative;margin:0;background:#c7c4c4;display:grid;place-items:center;min-height:420px}
    .cs-layout figure img {width:100%;height:clamp(420px,57vh,640px);background:none}
    .cs-layout h3 {font:600 11px "Hanken Grotesk",system-ui,sans-serif;letter-spacing:.14em;text-transform:uppercase;margin:24px 0 8px;color:var(--dim)}
    .cs-layout dl {display:grid;grid-template-columns:1fr auto;line-height:2}
    .cs-layout dd {margin:0;font-variant-numeric:tabular-nums}
    .cs-layout article {overflow-wrap:anywhere;min-width:0}
    .cs-outfit div {display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px}
    .cs-outfit button {margin:0;padding:7px;font-size:13px}
    .cs-outfit > button {margin:8px 0;width:100%;justify-content:center}
    .cs-outfit > button:disabled {opacity:.55;cursor:default}
    .cs-outfit small {display:block}
    .cs-outfit section {border-top:1px solid var(--edge);margin-top:14px;padding-top:10px}
    .cs-outfit section button {margin-top:6px;width:100%;justify-content:center}
    .cs-outfit section button:disabled {opacity:.5;cursor:default}
    @media(min-width:900px){.cs-layout article:has(.cs-rig:not([hidden])) {max-height:max(600px,calc(100vh - 170px));overflow:auto}}
    .cs-animation {max-height:68vh;overflow:auto;font-variant-numeric:tabular-nums}
    .cs-animation label:has(input[type=number]) {display:flex;align-items:center;justify-content:space-between}
    .cs-animation input[type=checkbox] {display:inline-block;width:auto;vertical-align:middle}
    .cs-sheet {width:min(94vw,99vh,1080px);padding:16px;border:1px solid var(--edge);border-radius:16px;
      background:var(--base);color:var(--ink);box-sizing:border-box;margin:auto}
    .cs-sheet::backdrop {background:#15181dcc}
    .cs-sheet header {display:flex;align-items:center;gap:10px;margin-bottom:10px}
    .cs-sheet header b {margin-right:auto}
    .cs-sheet header button {width:auto;padding:6px 12px}
    .cs-sheet .cs-tiles {display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
    .cs-sheet canvas {position:static;display:block;cursor:default;height:auto;border-radius:8px;margin-bottom:4px}
    .cs-sheet .cs-tiles div {font-size:12px;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
    @media(max-width:660px){.cs-sheet .cs-tiles {grid-template-columns:repeat(2,minmax(0,1fr))}}
    .cs-animation h3 {margin-top:14px}
    .cs-animation dl {font-size:13px;margin:8px 0}
    .cs-strand {margin:10px 0;border-block:1px solid var(--edge);padding:6px 0}
    .cs-strand [hidden] {display:none!important}
    .cs-strand fieldset {border:none;padding:0;margin:0;min-width:0}
    .cs-strand label,.cs-strand small {display:block;margin:6px 0;font-size:13px}
    .cs-strand select,.cs-strand button {width:100%;justify-content:center;margin:3px 0;padding:6px;
      color:inherit;background:var(--base);border:1px solid var(--edge);border-radius:7px}
    .cs-strand button:last-child {background:var(--clay);color:var(--base)}
    .cs-strand button:disabled {opacity:.6}
    .cs-strand input[type=number] {width:33%;padding:5px;font-size:12px}
    .cs-rig summary {cursor:pointer;color:var(--clay);padding:4px 0}
    .cs-rig dl {font-size:13px;margin:8px 0}
    .cs-pose {margin:10px 0}
    .cs-pose small {display:block;margin:6px 0}
    .cs-pose label {display:grid;grid-template-columns:14px 1fr 54px;gap:6px;align-items:center;font-size:13px}
    .cs-pose output {text-align:right;font-variant-numeric:tabular-nums}
    .cs-pose input {width:100%;accent-color:var(--clay)}
    .cs-map label {display:flex;align-items:center;gap:6px;margin:5px 0;font-size:12px}
    .cs-map select {margin-left:auto;max-width:53%;padding:4px;background:var(--paper);color:var(--ink);border:1px solid var(--edge);border-radius:5px}
    .cs-map small {display:block;margin:6px 0}
    .cs-map button:disabled {opacity:.5}
    .cs-tree {overflow:auto;max-height:300px;font:13px/1.6 var(--mono);white-space:nowrap}
    .cs-tree summary {color:var(--ink);padding:0}
    .cs-tree details,.cs-tree div {padding-left:11px;border-left:1px solid var(--edge)}
    .cs-spring {margin:12px 0;padding:10px;border:1px solid var(--edge);border-radius:10px}
    .cs-spring label {display:block;margin:4px 0;font-size:13px}
    .cs-spring input[type=checkbox] {display:inline;width:auto;vertical-align:middle;accent-color:var(--clay)}
    .cs-spring input[type=range] {width:100%;accent-color:var(--clay)}
    .cs-spring span {float:right}
    .cs-heat h3 {margin-top:0}
    .cs-heat small {display:block;padding-top:11px;background:linear-gradient(90deg,#263344,#2183aa,#34ddc3,#ffda61,#ff5746) top/100% 6px no-repeat;margin-top:10px}
    .cs-heat span {float:right}
    .cs-heat p {font-size:13px;margin:6px 0}
    .cs-heat button {margin-top:0;width:100%;justify-content:center}
    .cs-presets {display:grid;grid-template-columns:1fr 1fr;gap:5px}
    .cs-pose .cs-presets button {margin:0;padding:7px 4px;text-align:center}
    .cs-pose select,.cs-heat select,.cs-export select {width:100%;padding:8px;background:var(--base);color:inherit;border:1px solid var(--edge);border-radius:8px;font:inherit}
    .cs-export p {padding:10px 12px;background:color-mix(in srgb,var(--dim) 10%,transparent);border-radius:8px;margin:8px 0;color:var(--ink);font-size:13px}
    .cs-export p[data-level=warning] {border-left:3px solid var(--clay);color:var(--clay)}
    .cs-parts {max-height:68vh;overflow:auto;padding-right:5px}
    .cs-parts details {border-top:1px solid var(--edge);padding:10px 0}
    .cs-parts summary {cursor:pointer;font-weight:600;margin-bottom:8px}
    .cs-parts details select,.cs-parts details button {margin:4px 0}
    .cs-parts textarea {border:1px solid var(--edge);border-radius:8px;padding:8px;background:var(--base);color:inherit}
    .cs-parts section {display:grid;grid-template-columns:1fr 1fr;gap:5px;margin:9px 0}
    .cs-parts button {justify-content:center;padding:6px;margin:0;font-size:13px}
    .cs-parts button:disabled {opacity:.48}
    .cs-parts button i {width:11px;height:11px;border-radius:50%;margin-right:5px}
    .cs-parts input {display:inline-block;width:auto;vertical-align:middle;padding:0;accent-color:var(--clay)}
    .cs-parts button[hidden],.cs-parts label[hidden] {display:none}
    .cs-parts label {font-size:13px;display:flex;align-items:center;gap:6px;margin:8px 0}
    .cs-parts small {display:block;margin:6px 0}
    .cs-face section {display:flex;gap:4px;flex-wrap:wrap}
    .cs-face section button {width:auto;flex:1 0 auto;font-size:12px;padding:6px 4px}
    .cs-face button:disabled {opacity:.5;cursor:default}
    .cs-face button[aria-pressed=true] {background:var(--clay);color:white}
    .cs-face small {overflow-wrap:anywhere}
    .cs-face button {justify-content:center;padding:6px;margin:7px 0}
    .cs-face details {border-top:1px solid var(--edge);padding:8px 0}
    .cs-face summary {cursor:pointer;font-weight:600}
    .cs-face label {display:block;margin-top:8px;font-size:12px}
    .cs-face span {float:right;color:var(--dim)}
    .cs-face input {padding:0;margin:5px 0;accent-color:var(--clay)}
    .cs-tabs {display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-bottom:14px}
    .cs-tabs button {width:auto;white-space:nowrap;margin:0;padding:6px 3px;justify-content:center;font-weight:600;font-size:12px;background:var(--raise);border-radius:14px}
    .cs-tabs button[aria-pressed=true] {background:var(--accent);color:var(--on-accent)}
    .cs-history {grid-template-columns:220px minmax(0,1fr) clamp(460px,38vw,600px)}
    .cs-chain {display:grid;grid-template-columns:155px minmax(0,1fr);gap:14px;margin-top:14px}
    .cs-chain button {gap:8px;padding:6px;font-size:13px;position:relative;margin:0 0 12px}
    .cs-chain button:not(:last-child)::after {content:"";position:absolute;left:26px;bottom:-13px;width:2px;height:12px;background:var(--edge)}
    .cs-chain button img,.cs-chain button i {width:40px;height:40px;flex:none;object-fit:cover}
    .cs-chain button i {display:grid;place-items:center;background:color-mix(in srgb,var(--dim) 12%,transparent);border-radius:7px;font:15px monospace}
    .cs-chain section {padding:12px;border-radius:10px;border:1px solid var(--edge);max-height:clamp(380px,53vh,580px);overflow:auto;font-size:13px}
    .cs-chain section img {width:100%;height:116px;margin-top:8px}
    .cs-chain h3 {margin:12px 0 4px}
    .cs-chain summary {cursor:pointer;color:var(--clay);padding:5px 0}
    .cs-chain small {font-size:12px;white-space:pre-wrap}
    .cs-chain .cs-warning {padding:8px;border-left:2px solid var(--clay);background:color-mix(in srgb,var(--clay) 9%,transparent)}
    @container(max-width:1099px){.cs-layout.cs-history {grid-template-columns:220px 1fr}.cs-history article {grid-column:1/-1}}
    @media(max-width:540px){.cs-chain {display:block}.cs-chain section {max-height:none}}
    .cs-preview {display:grid;grid-template-rows:auto 1fr auto auto;min-width:0;background:var(--surface);align-self:start}
    .cs-tools,.cs-budget,.cs-budget div {display:flex;align-items:center;flex-wrap:wrap;gap:9px;font:12px "Hanken Grotesk",system-ui,sans-serif}
    .cs-tools,.cs-budget {padding:9px 12px;border-block:1px solid var(--edge)}
    .cs-tools[hidden],.cs-budget[hidden] {display:none}
    .cs-tools select,.cs-budget select {background:var(--base);color:inherit;border:1px solid var(--edge);padding:5px;border-radius:7px}
    .cs-tools label {display:flex;align-items:center;gap:4px;cursor:pointer}
    @media(min-width:1100px){.cs-layout article:has(.cs-item details[open]) {max-height:max(600px,calc(100vh - 170px));overflow:auto}}
    .cs-item .cs-oar {display:block;border-left:3px solid var(--clay);padding-left:8px;margin:8px 0 14px}
    .cs-item fieldset input[placeholder] {width:100%;padding:6px;margin-top:6px}
    .cs-item fieldset section {display:flex;gap:5px;flex-wrap:wrap}
    .cs-item fieldset section button {margin:3px 0;font-size:12px;overflow-wrap:anywhere}
    .cs-item fieldset select {padding:4px;background:var(--base);color:inherit;border:1px solid var(--edge);border-radius:6px}
    .cs-item fieldset button {width:auto;display:inline-flex;justify-content:center;padding:6px 12px;margin:8px 0}
    .cs-item fieldset button:disabled {opacity:.55;cursor:default}
    .cs-item summary {cursor:pointer;font-weight:600;padding:7px 0;color:var(--clay)}
    .cs-item fieldset {border:0;padding:0;min-width:0;margin:0 0 8px}
    .cs-item fieldset div {display:grid;grid-template-columns:repeat(3,1fr);gap:5px}
    .cs-item fieldset input[type=number] {min-width:0;width:100%;padding:5px 2px}
    .cs-item fieldset label {font-size:12px;gap:3px}
    .cs-item label {display:flex;align-items:center;gap:7px;cursor:pointer;margin-bottom:5px}
    .cs-item input,.cs-tools input {width:auto;accent-color:var(--clay);margin:0}
    .cs-budget div {gap:6px}
    .cs-budget span {padding:4px 7px;border-radius:6px;background:var(--edge)}
    .cs-budget [data-state="Fits"] {background:#c3e8cd;color:#144627}
    .cs-budget [data-state="Next tier"] {background:#ffe4ad;color:#693e05}
    .cs-budget [data-state="Over"] {background:#ffd1ca;color:#791d1b}
    .cs-budget small {overflow-wrap:anywhere}
    .cs-transport {display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding:12px;border-top:1px solid var(--edge)}
    .cs-transport[hidden] {display:none}
    .cs-transport button,.cs-transport select {width:auto;margin:0;padding:6px 10px;border:1px solid var(--edge);
      border-radius:8px;background:var(--base);color:inherit;font:inherit;max-width:100%}
    .cs-transport button {justify-content:center;min-width:68px;background:var(--clay);color:var(--base)}
    .cs-transport button:hover {color:var(--ink)}
    .cs-transport :disabled {opacity:.5;cursor:default}
    .cs-transport input {padding:0;accent-color:var(--clay);cursor:pointer;flex:1;min-width:80px}
    .cs-transport span {font:12px var(--mono)}
    .cs-transport section {display:flex;gap:10px;align-items:center;width:100%}
    .cs-transport small {margin-left:auto}
    @container(max-width:899px){.cs-layout {grid-template-columns:200px 1fr}.cs-layout article {grid-column:1/-1}}
    @container(max-width:620px){.cs-layout {display:block}.cs-layout aside {margin-bottom:12px}}
${resizeCss}  </style><aside aria-label="Character library"><input data-local type="search" placeholder="Search characters" aria-label="Search characters">
    <details><summary>Filters</summary></details><div></div><p role="status"></p></aside><div class="cs-preview">
      <div class="cs-tools" hidden></div><div class="cs-viewport"><figure></figure></div>
      <div class="cs-budget" hidden role="group" aria-label="Provisional budgets"></div>
      <div class="cs-transport" hidden role="group" aria-label="Animation controls"></div>
    </div><article aria-live="polite"></article>`;
  stage.querySelector(".cs-empty").replaceWith(layout);
  const list = layout.querySelector("aside div");
  const search = layout.querySelector("input");
  const figure = layout.querySelector("figure");
  const sizer = viewerResize(layout,layout.querySelector(".cs-viewport"));
  const tools = layout.querySelector(".cs-tools");
  const budget = layout.querySelector(".cs-budget");
  const bar = layout.querySelector(".cs-transport");
  const panel = layout.querySelector("article");
  const tabs = document.createElement("div");
  tabs.className = "cs-tabs";
  panel.append(tabs);
  const article = add(panel,"div");
  const sources = add(panel,"div");
  const rig = add(panel,"div");
  rig.className = "cs-rig";
  const checks = add(panel,"div");
  checks.className = "cs-export";
  async function showChecks(c,bake) {
    const box = add(checks,"div");
    add(box,"strong",bake ? "Baked draft / "+bake.lineage.revision.slice(0,13) : c.workspaceRev);
    add(box,"h2",c.name);
    add(box,"h3","Export preview");
    if (!c.stats) return void add(box,"small","No validated GLB to check.");
    const loading=add(box,"small","Checking GLB...");
    try {
      const query=new URLSearchParams({id:c.id,rev:c.workspaceRev,sha:c.digest.slice(7)});
      const data=bake ? await bake.preview() : await apiFetch("plugin/characters/export-preview?"+query);
      loading.remove();
      if (data.blocked) {
        add(box,"p",data.blocked).dataset.level="warning";
        return;
      }
      const select=add(box,"select");
      select.setAttribute("aria-label","Preview engine");
      const list=add(box,"section");
      list.setAttribute("aria-live","polite");
      for (const {name} of data.profiles) select.add(new Option(name+(name===data.engine ? " (project)" : ""),name));
      if (data.engine) select.value=data.engine;
      select.onchange=()=>{
        list.replaceChildren();
        for (const {message,severity} of data.profiles[select.selectedIndex].messages)
          add(list,"p",message).dataset.level=severity;
      };
      select.onchange();
      add(box,"h3","Checked GLB");
      add(box,"strong",(bake?.lineage.outputs.glb ?? c.digest).slice(0,19)+"...");
      add(box,"small",bake ? "Includes the baked jumper tint." : "Workspace model only. Preview tints and items are excluded.");
      add(box,"p","Comparing engines leaves project settings unchanged."+(bake?.publish ? "" : " Publishing needs a reviewed bake."));
      if (bake?.publish) {
        const button=add(box,"button","Publish to game"), note=add(box,"small");
        button.className="btn";
        button.dataset.action="char_publish";
        button.onclick=async()=>{
          button.disabled=true;
          note.textContent="Publishing...";
          try {
            const result=await bake.publish();
            note.textContent="Published / manifest "+String(result.manifestHash).slice(0,12);
          } catch (e) {
            note.textContent="Not published: "+(e?.message ?? "refused");
            button.disabled=false;
          }
        };
      }
    } catch {
      loading.remove();
      add(box,"p","Checks unavailable. Reopen the revision and try again.").dataset.level="warning";
    }
  }
  const parts=add(panel,"div");
  parts.className="cs-parts cs-export";
  let activateParts, activateHeat, posePanel, mappedSlots;
  function updatePose() {
    if (posePanel && mappedSlots) posePanel.update(mappedSlots);
  }
  const animation=add(panel,"div");
  animation.className="cs-animation cs-strand";
  const face=add(panel,"div");
  face.className="cs-face cs-animation";
  let motion,activateFace;
  const panes = [["anim","Overview",article],["animation","Animation",animation],["face","Face",face],["parts","Parts",parts],["rig","Rig",rig],["sources","Sources",sources],["export","Export",checks]];
  function pane(key) {
    layout.classList.toggle("cs-history",key === "sources");
    panes.forEach(([name,,element],i)=>{
      element.hidden = name !== key;
      tabs.children[i].setAttribute("aria-pressed",name === key);
    });
    if (article.hidden) article.querySelector(".cs-item details")?.removeAttribute("open");
    if (rig.hidden) { posePanel?.close(); rig.querySelector(".cs-strand")?.removeAttribute("open"); activateHeat?.(false); }
    if (face.hidden) activateFace?.(false);
    activateParts?.(!parts.hidden);
    motion?.refresh();
    if (!face.hidden) activateFace?.(true);
    if (!rig.hidden) activateHeat?.(true);
    if (key === "export" && !checks.childElementCount) showChecks(selected,draft);
    if (key === "sources" && !sources.childElementCount) sourcesPane(sources,selected,apiFetch,draft?.lineage);
    if (key === "rig" && !rig.querySelector(".cs-report")) {
      if (draft && !draft.rig) add(rig,"strong","Parent rig / "+draft.lineage.parent);
      const report=add(rig,"div");
      report.className="cs-report";
      rigPane(report,selected,apiFetch,draft?.rig,slots=>{
        if (!rig.contains(report)) return;
        mappedSlots=slots;
        updatePose();
      });
    }
  }
  for (const [key,label] of panes) add(tabs,"button",label).onclick = () => {
    const next = new URL(location.href);
    next.searchParams.set("pane",key);
    history.replaceState(history.state,"",next);
    pane(key);
  };
  const url = new URL(location.href);
  let selected = characters.find(c => c.id === url.searchParams.get("id")) ?? characters[0];
  function add(parent, tag, text) {
    const item = document.createElement(tag);
    if (text) item.textContent = text;
    parent.append(item);
    return item;
  }
  function portrait(parent,c,size) {
    if (!c.preview) return;
    const img = add(parent,"img");
    img.alt = "";
    if (size) img.width = img.height = size;
    img.src = c.preview;
  }
  let viewer, pending, draft;
  async function itemPreview(panel,params,opened,signal) {
    try {
      const [set,{items:[item]}] = await Promise.all([
        apiFetch("plugin/characters/sockets?"+params),apiFetch("plugin/characters/items")
      ]);
      if (signal.aborted) return;
      const [socket]=set.sockets;
      const attachment = await opened.attach(socket,item);
      if (signal.aborted) return;
      add(panel,"h3","Item preview");
      const label = add(panel,"label",item.name);
      const input = document.createElement("input");
      input.type = "checkbox";
      input.onchange = () => attachment.toggle(input.checked);
      label.prepend(input);
      attachment.edit(panel,input,set,apiFetch,params);
      const editor=panel.querySelector("details");
      const reserved=add(add(panel,"label","Game owns both hands / Reserved"),"input");
      reserved.type="checkbox";
      reserved.parentNode.prepend(reserved);
      add(panel,"small","Two-handed actions need IK or a clip. Reserved holds both hands for the game.").className="cs-oar";
      const controls=add(panel,"fieldset");
      add(controls,"legend","Loadouts");
      const strip=add(controls,"section");
      const name=add(controls,"input");
      name.placeholder="Loadout name";
      name.setAttribute("aria-label",name.placeholder);
      name.maxLength=32;
      const save=add(controls,"button","Save loadout"), note=add(panel,"small");
      const url="plugin/characters/loadouts?"+params;
      let current=set.socketSetSha, dirty=false, busy=false;
      function update() {
        if (reserved.checked) {
          editor.open=false;
          input.checked=false;
        }
        editor.inert=input.disabled=reserved.checked;
        attachment.toggle(input.checked);
        controls.disabled=dirty || busy;
        save.disabled=!set.generation || !/^[A-Za-z0-9][A-Za-z0-9 _-]{0,31}$/.test(name.value.trim());
        note.textContent=dirty?"Save or reset the socket first.":input.checked?
          "Saving registers the CC0 "+item.name+". Grip pose pending.":reserved.checked?"State only. No two-handed animation.":"Hands free";
      }
      reserved.onchange=input.onchange=name.oninput=update;
      function show(row) {
        const short=row.loadoutRev.slice(7,13);
        if (strip.querySelector('[data-rev="'+row.loadoutRev+'"]')) return;
        const button=add(strip,"button",row.name+" / "+short);
        button.dataset.rev=row.loadoutRev;
        button.title=row.mode;
        button.onclick=()=>{
          reserved.checked=row.mode==="reserved";
          input.checked=row.mode==="carry";
          name.value=row.name;
          update();
        };
      }
      panel.addEventListener("offset",e=>{
        dirty=e.detail.dirty;
        if (current!==e.detail.previous) strip.replaceChildren();
        current=e.detail.previous;
        update();
      });
      save.onclick=async()=>{
        busy=true;
        update();
        const socketSetSha=current;
        try {
          const mode=reserved.checked?"reserved":input.checked?"carry":"free";
          const row=await apiFetch(url,{method:"POST",generation:set.generation,
            body:{name:name.value.trim(),mode,socketSetSha,item:item.id}});
          if (!row?.loadoutRev) throw Error();
          if (current===socketSetSha) show(row);
          note.textContent="Saved loadout / "+row.name;
        } catch { note.textContent="Save failed. Reload to check the socket and item."; }
        finally { busy=false; controls.disabled=dirty; }
      };
      update();
      apiFetch(url).then(result=>{
        for (const row of result.loadouts) if (row.socketSetSha===current) show(row);
      }).catch(()=>{note.textContent="Could not verify saved loadouts.";});
      add(panel,"button","Browse Sketchfab").onclick=openSearch;
      add(panel,"small",socket.name+" \u00b7 Studio only \u00b7 "+item.licence).title = item.source+" \u00b7 "+item.sha256;
    } catch {
      if (!signal.aborted) add(panel,"small","Item unavailable. Check the socket set and revision.");
    }
  }
  async function preview(c,signal) {
    const status = add(figure,"figcaption","Opening 3D preview\u2026");
    status.setAttribute("role","status");
    let runtime;
    try {
      // The studio shell and its chat come first: three.js and the model download start once the
      // chat's live stream has an outcome (the shell's SS_CHAT_SETTLED; absent outside the studio).
      await globalThis.SS_CHAT_SETTLED;
      if (signal.aborted) return;
      runtime = await import("./viewer.js");
    } catch {
      if (signal.aborted) return;
      status.replaceChildren();
      const message = add(status,"span","3D runtime unavailable. Setup reloads this tab. ");
      const setup = add(status,"button","Set up viewer");
      setup.className = "btn";
      setup.onclick = async () => {
        setup.disabled = true;
        message.textContent = "Setting up the 3D viewer… ";
        try {
          let result = await apiFetch("gallery/viewer/fetch",{method:"POST",body:{groups:["view"]}});
          for (let i=0; result.state==="fetching" && i<480; i++) {
            await new Promise(resolve=>setTimeout(resolve,500));
            if (signal.aborted) return;
            result = await apiFetch("gallery/viewer/status?groups=view");
          }
          if (signal.aborted) return;
          // A failed module import is cached for the lifetime of this document.
          if (result.state==="ready") return location.reload();
          message.textContent = result.state==="offline" ? "Connect to the internet and retry. " :
            "Viewer setup incomplete. Check the studio runtime settings and retry. ";
        } catch {
          message.textContent = "Could not reach the studio. Reconnect and retry. ";
        }
        setup.disabled = false;
      };
      return;
    }
    if (signal.aborted) return;
    try {
      const params = new URLSearchParams({id:c.id,rev:c.workspaceRev});
      let bytes = draft?.bytes;
      if (!bytes) {
        const {ticket} = await apiFetch("plugin/characters/ticket?"+params+"&sha="+c.digest.slice(7),
          {method:"POST",body:{}});
        if (signal.aborted) return;
        const response = await fetchModel("plugin/characters/model?"+params,ticket,signal);
        if (!response.ok) throw new Error();
        bytes = await response.arrayBuffer();
      }
      if (signal.aborted) return;
      viewer ??= runtime.createViewer(figure);
      const opened = await viewer.open(bytes,signal,(time,duration,playing) => {
        play.textContent = playing ? "Pause" : "Play";
        play.disabled = scrub.disabled = !duration;
        scrub.value = duration ? time / duration : 0;
        clock.textContent = time.toFixed(2)+" / "+duration.toFixed(2)+" s";
        scrub.setAttribute("aria-valuetext",clock.textContent);
      },draft?.view);
      if (signal.aborted) return;
      const {height,clips,player} = opened;
      figure.querySelector("img")?.remove();
      const label = name => status.textContent = height.toFixed(2)+" m · "+name+" · Drag to orbit";
      label("Rest pose");
      tools.innerHTML = '<select data-local aria-label="Lighting"></select>';
      const lighting = tools.firstChild;
      for (const name of ["Studio grey","Predawn","Morning","Noon","Golden","Blue","Night"])
        lighting.add(new Option(name,name.split(" ")[0].toLowerCase()));
      lighting.onchange = () => opened.light(lighting.value);
      for (const [key,text] of [["scale","1.60 m figure"],["skeleton","Skeleton"],["wireframe","Wireframe"]]) {
        const toggle = add(tools,"label",text);
        const input = document.createElement("input");
        input.type = "checkbox";
        input.disabled = key === "skeleton" && !c.stats.joints;
        input.onchange = () => opened[key](input.checked);
        toggle.prepend(input);
      }
      sizer.controls(tools);
      tools.hidden = false;
      showBudget(budget,c);
      const weights=document.createElement("div");
      activateHeat=opened.heatmap(weights);
      rig.prepend(weights);
      params.set("sha",c.digest.slice(7));
      if (draft?.lineage.inputs.edit) {
        add(weights,"strong","Rig draft / "+draft.lineage.revision.slice(0,13));
        add(weights,"p",editSummary(draft.lineage.inputs.edit));
        const edit=draft.lineage.inputs.edit;
        if (["paint","smooth","normalize"].includes(edit.op)) activateHeat?.(!rig.hidden,draft.reviewBone ?? edit.bone);
        if (edit.op==="rest") {
          const show=opened.restAxis(edit);
          if (show) {
            const label=add(weights,"label"," Show "+edit.from+" axis at draft length");
            const toggle=document.createElement("input");
            toggle.type="checkbox";
            toggle.checked=true;
            toggle.onchange=()=>show(toggle.checked);
            label.prepend(toggle);
          }
        }
        add(weights,"button","Back to parent").onclick=()=>select(selected);
      }
      if (!draft && c.hasMasks) {
        opened.chain(weights,apiFetch,params,bar,result=>select(c,result),name=>activateHeat?.(!rig.hidden,name));
        activateParts=opened.parts(parts,apiFetch,params,bar);
        if (!parts.hidden) activateParts(true);
      }
      if (!draft && c.hasSockets) itemPreview(article.querySelector(".cs-item"),params,opened,signal);
      if (!draft && c.hasMasks) {
        outfit(article.querySelector(".cs-outfit"),apiFetch,params,opened,signal,result=>select(c,result));
      }
      posePanel=opened.testPose(weights,active=>{
        if (active) {
          const clip=bar.querySelector("select");
          if (clip) { clip.selectedIndex=0; player.select(-1); }
        }
        label(active?"Test pose":"Rest pose");
      });
      updatePose();
      const showFace=opened.face(face,draft?null:{apiFetch,params},label);
      activateFace=active=>{
        const clip=bar.querySelector("select");
        if (active && clip?.selectedIndex>0) {
          clip.selectedIndex=0;
          clip.onchange();
        }
        bar.hidden=active || !clips.length;
        showFace(active);
      };
      if (!face.hidden) activateFace(true);
      if (!clips.length) { animation.textContent="No animation clips."; return; }
      bar.innerHTML = `<select data-local aria-label="Animation clip"><option>Rest pose</option></select>
        <button data-local type="button" disabled>Play</button><select data-local aria-label="Playback speed"></select>
        <small>Mixer only · Loop</small>
        <section><input data-local aria-label="Scrub" type="range" min="0" max="1" step="0.001" value="0" disabled>
        <span>0.00 / 0.00 s</span></section>`;
      const [clip,speed] = bar.querySelectorAll("select");
      const play = bar.querySelector("button"), scrub = bar.querySelector("input"), clock = bar.querySelector("span");
      for (const [i,item] of clips.entries()) {
        const option = new Option(item.name.split("|").at(-1) || "Clip "+(i+1));
        option.disabled = !(item.duration > 0);
        clip.add(option);
      }
      for (const rate of [0.1,0.25,0.5,0.75,1,1.25,1.5,2]) speed.add(new Option(rate+"×",rate));
      speed.value = "1";
      clip.onchange = () => {
        posePanel.close();
        label(clip.selectedOptions[0].text);
        player.select(clip.selectedIndex-1);
      };
      motion=opened.animation(animation,clip);
      if (!draft) motion.events=eventEditor(animation,clip,clips,player,apiFetch,params);
      play.onclick = () => player.toggle();
      scrub.oninput = () => player.seek(scrub.valueAsNumber);
      speed.onchange = () => player.setSpeed(Number(speed.value));
      const edit=draft?.lineage.inputs.edit;
      if (edit?.op==="chain" && edit.reweight && edit.points) opened.springs(weights,edit,bar,draft.lineage.spring,async settings=>{
        const record=await draft.saveSpring(settings);
        if (!signal.aborted) {
          draft.lineage.spring=record;
          sources.replaceChildren();
          if (!sources.hidden) sourcesPane(sources,selected,apiFetch,draft.lineage);
        }
        return record;
      });
      bar.hidden = !face.hidden;
    } catch {
      status.textContent = "3D preview unavailable. Check WebGL and reload the revision.";
    }
  }
  function select(c,result) {
    draft = result;
    if (draft) c = {...c,digest:draft.lineage.outputs.glb,stats:draft.stats??{...c.stats,bytes:draft.bytes.byteLength}};
    pending?.abort();
    face.textContent="Loading face...";
    motion=activateFace=activateHeat=activateParts=posePanel=mappedSlots=undefined;
    animation.textContent="Loading clips...";
    parts.textContent="Parts requires a single skinned atlas revision.";
    viewer?.clear();
    tools.hidden = budget.hidden = true;
    tools.replaceChildren();
    budget.replaceChildren();
    bar.hidden = true;
    bar.replaceChildren();
    selected = characters.find(item=>item.id===c.id);
    for (const button of list.children) button.setAttribute("aria-pressed", button.dataset.char === c.id);
    figure.replaceChildren();
    portrait(figure,c);
    sources.replaceChildren();
    rig.replaceChildren();
    panel.scrollTop=0;
    checks.replaceChildren();
    const key = new URL(location.href).searchParams.get("pane");
    pane(panes.some(([name])=>name===key) ? key : "anim");
    article.replaceChildren();
    if (draft) {
      add(article,"strong","Baked draft / "+draft.lineage.revision.slice(0,13)).title = draft.lineage.revision;
      if (draft.lineage.inputs.edit) add(article,"small","Rig edit / Unpublished");
      else add(article,"small","Jumper "+draft.lineage.tints.jumper+" / Unpublished");
      add(article,"button",draft.lineage.inputs.edit?"Back to parent":"Back to outfit").onclick = () => select(selected);
    } else add(article,"strong",c.workspaceRev ?? "Reference image");
    add(article,"h2",c.name);
    add(article,"p",[c.role,c.kind,...c.tags].join(" · "));
    if (c.issue || c.historyIssue) add(article,"p",[c.issue,c.historyIssue].filter(Boolean).join(" · "));
    if (c.inputs?.licence) add(article,"small",c.inputs.creator+" · "+c.inputs.licence);
    if (c.tripo) add(article,"small","Tripo · "+c.tripo.tasks+" tasks · "+c.tripo.credits+" credits");
    if (!c.stats) return;
    pending = new AbortController();
    if (!draft && c.hasMasks) add(article,"div").className = "cs-outfit";
    if (!draft && c.hasSockets) add(article,"div").className = "cs-item";
    preview(c,pending.signal);
    add(article,"h3","Model details");
    const dl = add(article,"dl");
    for (const key of ["meshes","vertices","triangles","joints"]) {
      add(dl,"dt",key[0].toUpperCase()+key.slice(1));
      add(dl,"dd",c.stats[key].toLocaleString("en-US"));
    }
    add(article,"h3","Clips · " + c.stats.clips.length);
    add(article,"div",c.stats.clips.map(name => name.split("|").at(-1)).join(" · "));
    add(article,"h3","GLB checksum");
    add(article,"small",(c.stats.bytes/1e6).toFixed(2)+" MB · "+c.digest.slice(0,19)+"…").title = c.digest;
  }
  const filters = addFilters();
  function addFilters() {
    const box = layout.querySelector("aside details");
    const fields = {role:"All roles",kind:"All kinds",stage:"All stages",approved:"Design approval",needsAttention:"Attention"};
    return Object.entries(fields).map(([key,label])=>{
      const control = add(box,"select");
      control.setAttribute("aria-label",label);
      control.add(new Option(label,""));
      const options = key === "approved" ? [["true","Design approved"],["false","No approval recorded"]] :
        key === "needsAttention" ? [["true","Needs attention"],["false","No issues found"]] :
        [...new Set(characters.map(c=>c[key]))].sort().map(value=>[value,value]);
      for (const [value,text] of options) control.add(new Option(text,value));
      control.onchange = filter;
      return {key,control};
    });
  }
  function filter() {
    const active = filters.filter(f=>f.control.value);
    layout.querySelector("aside summary").textContent = active.length ? "Filters · "+active.length : "Filters";
    list.replaceChildren();
    for (const c of characters) {
      if (active.some(({key,control})=>String(c[key])!==control.value)) continue;
      if (![c.id,c.name,c.role,c.kind,c.stage,...c.tags].join(" ").toLowerCase().includes(search.value.trim().toLowerCase())) continue;
      const button = add(list,"button");
      button.type = "button";
      button.dataset.char = c.id;
      button.setAttribute("aria-pressed",selected === c);
      portrait(button,c,52);
      const label = add(button,"span");
      add(label,"b",c.name);
      add(label,"small",c.role+" · "+c.kind);
      add(label,"strong",c.stage);
      if (c.approved) {
        const mark = add(label,"b"," ✓");
        mark.title = "Design approved";
        mark.setAttribute("aria-label",mark.title);
      }
      if (c.needsAttention) add(label,"small","Needs attention");
      const facts = [];
      if (c.stats) facts.push(c.stats.clips.length+" clips");
      if (c.tripo) facts.push("~$"+c.tripo.usdEst.toFixed(2));
      if (facts.length) add(label,"small",facts.join(" · ")).title = "Estimated Tripo cost only";
      if (c.lastRecorded) add(label,"small",c.lastRecorded.slice(0,10)).title = "Last recorded source activity";
      button.onclick = () => {
        const next = new URL(location.href);
        next.searchParams.set("id",c.id);
        history.replaceState(history.state,"",next);
        select(c);
      };
    }
    layout.querySelector("aside p").textContent = !list.children.length ? "No matches" :
      skipped ? skipped+" unreadable records" : "";
  }
  search.oninput = filter;
  filter();
  select(selected);
}
