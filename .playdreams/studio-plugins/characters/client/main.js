import { eventEditor } from "./events.js";
import { extensionsPane,hasExtensions } from "./extensions.js";
import { sketchfab } from "./sketchfab.js";
import { outfit } from "./tint.js";
import { rigPane } from "./rig.js";
import { showBudget } from "./budget.js";
import { sourcesPane,editSummary } from "./sources.js";
import { viewerResize, css as resizeCss } from "./resize.js";
import { createUnsaved } from "./unsaved.js";
import { NEEDS_MODEL,previewMessage } from "./preview-message.js";
import { versionSwitch } from "./versions.js";
import { viewBar } from "./view-bar.js";
import { lookStage } from "./look-stage.js";
import { publishPanel } from "./publish.js";
import { imageName,saveButton,saveImage } from "./save-image.js";
import { mountTransport,stageKeys } from "./transport.js";
import { clipList,clipRows,pickClip } from "./clips.js";
import { DEFAULT_PARTS_PALETTE } from "./segment.js";
import { layoutCss, pageCss } from "./styles.js";

export async function mount({ root, apiFetch, fetchModel }) {
  const style = document.createElement("style");
  style.textContent = pageCss;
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
    // A sign-in that was refused says why, as the bar at the top does. A reload would not help.
    detail.textContent = ["NO_SESSION","BAD_TOKEN"].includes(error.code)
      ? "Ask Jen to open Art Studio again to start a session."
      : error.status === 401 ? error.message : "Check your studio connection and reload this page.";
  }
}

function showLibrary(stage, characters, skipped, apiFetch, fetchModel, openSearch) {
  const layout = document.createElement("div");
  layout.className = "cs-layout";
  layout.innerHTML = `<style>${layoutCss}${resizeCss}</style><aside aria-label="Character library"><input data-local type="search" placeholder="Search characters" aria-label="Search characters">
    <details><summary>Filters</summary></details><div></div><p role="status"></p></aside><div class="cs-preview">
      <div class="cs-tools" hidden></div><div class="cs-viewport"><figure></figure></div>
      <div class="cs-transport" hidden role="group" aria-label="Animation controls"></div>
      <div class="cs-budget" hidden role="group" aria-label="Provisional budgets"></div>
    </div><article aria-live="polite"></article>`;
  stage.querySelector(".cs-empty").replaceWith(layout);
  const list = layout.querySelector("aside div");
  const search = layout.querySelector("input");
  const figure = layout.querySelector("figure");
  const sizer = viewerResize(layout,layout.querySelector(".cs-viewport"));
  const foot = add(layout.querySelector(".cs-viewport"),"div");
  foot.className = "cs-foot";
  const views = viewBar(foot);
  let saveMark;
  const tools = layout.querySelector(".cs-tools");
  const look = lookStage({foot,figure,apiFetch,beforeStart:()=>motion?.end(),onLive(on) {
    for (const el of tools.querySelectorAll("[data-studio]")) el.inert = on; // lighting and overlays
    saveMark?.off(on);
  }});
  const budget = layout.querySelector(".cs-budget");
  const bar = layout.querySelector(".cs-transport");
  const panel = layout.querySelector("article");
  const tabs = document.createElement("div");
  tabs.className = "cs-tabs";
  const head = add(panel,"div");
  head.className = "cs-head";
  head.append(tabs);
  const versions = versionSwitch(head,result=>flip(result,result ? "open the draft" : "open the workspace model"));
  const unsaved = createUnsaved(head,()=>list.querySelector('[aria-pressed="true"]'));
  let edits = unsaved.start();
  const article = add(panel,"div");
  const sources = add(panel,"div");
  const rig = add(panel,"div");
  rig.className = "cs-rig";
  const checks = add(panel,"div");
  checks.className = "cs-export";
  async function showChecks(c,bake) {
    const box = add(checks,"div");
    look.advice(add(checks,"div"));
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
      if (bake?.publish) publishPanel(box,{bake,looks:hasLooks,id:c.id,name:c.name});
    } catch {
      loading.remove();
      add(box,"p","Checks unavailable. Reopen the revision and try again.").dataset.level="warning";
    }
  }
  const parts=add(panel,"div");
  parts.className="cs-parts cs-export";
  let activateParts, activateHeat, posePanel, mappedSlots, nameClip;
  function updatePose() {
    if (posePanel && mappedSlots) posePanel.update(mappedSlots);
  }
  const animation=add(panel,"div");
  animation.className="cs-animation cs-strand";
  const face=add(panel,"div");
  face.className="cs-face cs-animation";
  const looks=add(panel,"div");
  looks.className="cs-looks cs-export";
  looks.hidden=true;
  let motion,activateFace,showClip;
  const panes = [["anim","Overview",article],["animation","Animation",animation],["face","Face",face],["parts","Parts",parts],["rig","Rig",rig],["sources","Sources",sources],["export","Export",checks]];
  function pane(key) {
    look.pause(["face","parts","rig"].includes(key));
    look.tab(key==="look");
    layout.classList.toggle("cs-history",key === "sources");
    panes.forEach(([name,,element],i)=>{
      element.hidden = name !== key;
      tabs.children[i].setAttribute("aria-pressed",name === key);
    });
    if (article.hidden) article.querySelector(".cs-item details")?.removeAttribute("open");
    if (rig.hidden) { posePanel?.close(); rig.querySelector(".cs-strand")?.removeAttribute("open"); activateHeat?.(false); }
    if (face.hidden) activateFace?.(false);
    activateParts?.(!parts.hidden);
    if (parts.hidden) nameClip?.();
    motion?.refresh();
    if (!animation.hidden) showClip?.();
    if (!face.hidden) activateFace?.(true);
    if (!rig.hidden) activateHeat?.(true);
    if (key === "export" && !checks.childElementCount) showChecks(selected,draft);
    if (key === "sources" && !sources.childElementCount) sourcesPane(sources,selected,apiFetch,draft?.lineage);
    if (key === "rig" && selected.stats && !rig.querySelector(".cs-report")) {
      if (draft && !draft.rig) add(rig,"strong","Parent rig / "+draft.lineage.parent);
      const report=add(rig,"div");
      report.className="cs-report";
      rigPane(report,selected,apiFetch,draft?.rig,slots=>{
        if (!rig.contains(report)) return;
        mappedSlots=slots;
        updatePose();
      },edits);
    }
  }
  const addTab = ([key,label]) => add(tabs,"button",label).onclick = () => openPane(key);
  panes.forEach(addTab);
  // Only a project with an extension for its engine has this tab.
  let hasLooks = false;
  hasExtensions(apiFetch).then(found=>{
    if (!found) return;
    hasLooks = true;
    const entry = ["look","Game look",looks];
    panes.push(entry);
    addTab(entry);
    extensionsPane(looks,selected.id,apiFetch,edits,look);
    pane(new URL(location.href).searchParams.get("pane")==="look" ? "look" : panes.find(([,,element])=>!element.hidden)[0]);
  });
  function openPane(key) {
    const open = () => {
      const next = new URL(location.href);
      next.searchParams.set("pane",key);
      history.replaceState(history.state,"",next);
      pane(key);
    };
    // Leaving Rig closes the bone editor. Every other pane keeps its edits.
    if (key === "rig") open();
    else edits.leave(open,"open "+panes.find(([name])=>name===key)[1],["bones"]);
  }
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
  // One reviewed draft per character stays at hand. capture() is the moment on the stage: camera, clip,
  // time, speed and Loop as one plain object, which the other version restores.
  let capture;
  function flip(result,target,list=edits) {
    list.leave(()=>select(selected,result,false,capture()),target);
  }
  async function itemPreview(panel,params,opened,signal,edits) {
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
        edits.set("socket","Hand socket",e.detail.dirty);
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
  /** The line on the stage: what is loading, what is shown, or why nothing is. */
  function say(text) {
    figure.querySelector("figcaption")?.remove();
    const line = add(figure,"figcaption",text);
    line.setAttribute("role","status");
    return line;
  }
  /** Panes that work on the open model must not go on saying they load. */
  function noModel() {
    for (const element of [animation,face,parts]) element.textContent = NEEDS_MODEL;
    if (!rig.querySelector(".cs-no-model")) {
      const note = document.createElement("p");
      note.className = "cs-no-model";
      note.textContent = NEEDS_MODEL;
      rig.prepend(note);
    }
  }
  function explain(step,c,state) {
    noModel();
    views.use();
    look.use();
    const {text,action} = previewMessage(step,c), line = say(text+" ");
    if (!action) return;
    const button = add(line,"button",action==="retry" ? "Try again" : "Open Sources");
    button.type = "button";
    button.className = "btn";
    const again = draft;
    button.onclick = () => action==="retry" ? edits.leave(()=>select(c,again,true,state),"try again") : openPane("sources");
  }
  async function preview(c,signal,focus,edits,state) {
    const review = result => {
      versions.keep(result);
      flip(result,"open the draft",edits);
    };
    const status = say("Opening 3D preview\u2026");
    let runtime;
    try {
      // The studio shell and its chat come first: three.js and the model download start once the
      // chat's live stream has an outcome (the shell's SS_CHAT_SETTLED; absent outside the studio).
      await globalThis.SS_CHAT_SETTLED;
      if (signal.aborted) return;
      runtime = await import("./viewer.js");
    } catch {
      if (signal.aborted) return;
      noModel();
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
          if (result.state==="ready") {
            setup.onclick = () => edits.leave(()=>location.reload(),"reload the page");
            setup.textContent = "Reload";
            message.textContent = "Viewer ready. ";
            setup.disabled = false;
            return setup.click();
          }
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
    let step = "ticket";
    try {
      const params = new URLSearchParams({id:c.id,rev:c.workspaceRev});
      let bytes = draft?.bytes;
      if (!bytes) {
        const {ticket} = await apiFetch("plugin/characters/ticket?"+params+"&sha="+c.digest.slice(7),
          {method:"POST",body:{}});
        if (signal.aborted) return;
        step = "download";
        const response = await fetchModel("plugin/characters/model?"+params,ticket,signal);
        if (!response.ok) throw new Error();
        bytes = await response.arrayBuffer();
      }
      if (signal.aborted) return;
      step = "webgl";
      viewer ??= runtime.createViewer(figure,foot);
      step = "parse";
      // Everything that follows the clock: the play bar and the clip list.
      const follow = [];
      const opened = await viewer.open(bytes,signal,(...state)=>follow.forEach(run=>run(...state)),state?.view);
      if (signal.aborted) return;
      const {height,clips,player} = opened;
      figure.querySelector("img")?.remove();
      views.use(opened);
      look.use(opened,bytes);
      capture = () => {
        if (!face.hidden) activateFace?.(false); // puts the camera back
        return {view:opened.view(),light:lighting.value};
      };
      if (focus) figure.querySelector("canvas").focus({preventScroll:true});
      const label = name => status.textContent = height.toFixed(2)+" m · "+name+" · Drag to orbit";
      nameClip = () => label(bar.querySelector("select")?.selectedOptions[0].text ?? "Rest pose");
      nameClip();
      tools.innerHTML = '<select data-local data-studio aria-label="Lighting"></select>';
      const lighting = tools.firstChild;
      for (const name of ["Studio grey","Predawn","Morning","Noon","Golden","Blue","Night"])
        lighting.add(new Option(name,name.split(" ")[0].toLowerCase()));
      lighting.onchange = () => opened.light(lighting.value);
      if (state?.light) {
        lighting.value = state.light;
        lighting.onchange();
      }
      for (const [key,text] of [["scale","1.60 m figure"],["skeleton","Skeleton"],["wireframe","Wireframe"]]) {
        const toggle = add(tools,"label",text);
        toggle.dataset.studio = "";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.disabled = key === "skeleton" && !c.stats.joints;
        input.onchange = () => opened[key](input.checked);
        toggle.prepend(input);
      }
      saveMark = saveButton(tools,() => {
        const clip = clips[(bar.querySelector("select")?.selectedIndex ?? 0)-1];
        saveImage(opened.picture(),imageName(c.id,draft?.lineage.revision ?? c.workspaceRev,clip?.name,!!draft))
          .catch(error=>status.textContent = error.message);
      });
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
        add(weights,"button","Back to parent").onclick=()=>flip(undefined,"go back to the parent");
      }
      if (!draft && c.hasMasks) {
        opened.chain(weights,apiFetch,params,bar,review,name=>activateHeat?.(!rig.hidden,name),edits);
        activateParts=opened.parts(parts,apiFetch,params,bar,edits);
        if (!parts.hidden) activateParts(true);
      }
      if (!draft && c.hasSockets) itemPreview(article.querySelector(".cs-item"),params,opened,signal,edits);
      if (!draft && c.hasMasks) {
        outfit(article.querySelector(".cs-outfit"),apiFetch,params,opened,signal,review);
      }
      posePanel=opened.testPose(weights,active=>{
        const clip=bar.querySelector("select");
        if (active && clip) pickClip(clip,0,{keepPose:true});
        if (active) label("Test pose");
        else nameClip();
      });
      updatePose();
      const showFace=opened.face(face,draft?null:{apiFetch,params},label,edits);
      activateFace=active=>{
        const clip=bar.querySelector("select");
        if (active && clip?.selectedIndex>0) pickClip(clip,0);
        bar.hidden=active || !clips.length;
        views.pause(active);
        showFace(active);
      };
      if (!face.hidden) activateFace(true);
      if (!clips.length) { animation.textContent="No animation clips."; return; }
      const transport = mountTransport(bar,{clips,player,onSelect(index,detail) {
        if (!detail?.keepPose) posePanel.close();
        nameClip();
      }});
      follow.push(transport.update);
      stageKeys(figure.querySelector("canvas"),bar,transport,signal);
      const clip = transport.select;
      motion=opened.animation(animation,clip);
      motion.onCompare = () => look.studio();
      follow.push((time,duration,playing)=>look.pose(clip.selectedIndex-1,time,playing));
      if (!draft) motion.events=eventEditor(animation,clip,clips,player,apiFetch,params,edits);
      const choose = document.createElement("section");
      animation.prepend(choose);
      const list = clipList(choose,{rows:clipRows(clips),pick:transport.pick,toggle:transport.toggle});
      follow.push((time,duration,playing)=>list.sync(clip.selectedIndex-1,playing));
      list.sync(clip.selectedIndex-1,false);
      showClip = list.reveal;
      const stage = capture;
      capture = () => ({...stage(),...transport.state()});
      const edit=draft?.lineage.inputs.edit, shown=draft;
      if (edit?.op==="chain" && edit.reweight && edit.points) opened.springs(weights,edit,bar,draft.lineage.spring,async settings=>{
        const record=await shown.saveSpring(settings);
        shown.lineage.spring=record;
        if (!signal.aborted) {
          sources.replaceChildren();
          if (!sources.hidden) sourcesPane(sources,selected,apiFetch,draft.lineage);
        }
        return record;
      },edits);
      // Face works at rest: a clip would play on with its controls hidden.
      if (!face.hidden && state) state = {...state,clip:null,playing:false};
      if (state?.clip !== undefined && !transport.restore(state))
        status.textContent = state.clip.name.split("|").at(-1)+" is not in this version · Rest pose";
      if (!face.hidden) label("Face");
      bar.hidden = !face.hidden;
    } catch {
      if (!signal.aborted) explain(step,c,state);
    }
  }
  function select(c,result,focus,state) {
    if (c.id !== selected.id) versions.keep();
    capture = () => state;
    edits = unsaved.start(c.name);
    draft = result;
    versions.show(draft);
    if (draft) c = {...c,digest:draft.lineage.outputs.glb,stats:draft.stats??{...c.stats,bytes:draft.bytes.byteLength}};
    pending?.abort();
    face.textContent="Loading face...";
    motion=showClip=activateFace=activateHeat=activateParts=posePanel=mappedSlots=nameClip=undefined;
    animation.textContent="Loading clips...";
    parts.textContent="Parts requires a single skinned atlas revision.";
    views.use();
    look.use();
    viewer?.clear();
    tools.hidden = budget.hidden = true;
    tools.replaceChildren();
    budget.replaceChildren();
    bar.hidden = true;
    bar.replaceChildren();
    selected = characters.find(item=>item.id===c.id);
    for (const button of list.children) button.setAttribute("aria-pressed", button.dataset.char === c.id);
    reveal();
    figure.replaceChildren();
    portrait(figure,c);
    sources.replaceChildren();
    rig.replaceChildren();
    panel.scrollTop=0;
    checks.replaceChildren();
    looks.replaceChildren();
    look.cards([]);
    if (hasLooks) extensionsPane(looks,selected.id,apiFetch,edits,look);
    const key = new URL(location.href).searchParams.get("pane");
    pane(panes.some(([name])=>name===key) ? key : "anim");
    article.replaceChildren();
    if (draft) {
      add(article,"strong","Baked draft / "+draft.lineage.revision.slice(0,13)).title = draft.lineage.revision;
      if (draft.lineage.inputs.edit) add(article,"small","Rig edit / Unpublished");
      else add(article,"small","Jumper "+draft.lineage.tints.jumper+" / Unpublished");
      add(article,"button",draft.lineage.inputs.edit?"Back to parent":"Back to outfit").onclick = () => flip(undefined,"go back to the "+(draft.lineage.inputs.edit?"parent":"outfit"));
    } else add(article,"strong",c.workspaceRev ?? "Reference image");
    add(article,"h2",c.name);
    add(article,"p",[c.role,c.kind,...c.tags].join(" · "));
    if (c.issue || c.historyIssue) add(article,"p",[c.issue,c.historyIssue].filter(Boolean).join(" · "));
    if (c.inputs?.licence) add(article,"small",c.inputs.creator+" · "+c.inputs.licence);
    if (c.tripo) add(article,"small","Tripo · "+c.tripo.tasks+" tasks · "+c.tripo.credits+" credits");
    if (!c.stats) return explain(undefined,c);
    pending = new AbortController();
    if (!draft && c.hasMasks) add(article,"div").className = "cs-outfit";
    if (!draft && c.hasSockets) add(article,"div").className = "cs-item";
    preview(c,pending.signal,focus,edits,state);
    add(article,"h3","Model details");
    const dl = add(article,"dl");
    for (const key of ["meshes","vertices","triangles","joints"]) {
      add(dl,"dt",key[0].toUpperCase()+key.slice(1));
      add(dl,"dd",c.stats[key].toLocaleString("en-US"));
    }
    add(article,"h3","Clips · " + c.stats.clips.length);
    if (c.stats.clips.length) add(article,"button","Open Animation").onclick = () => openPane("animation");
    add(article,"h3","GLB checksum");
    add(article,"small",(c.stats.bytes/1e6).toFixed(2)+" MB · "+c.digest.slice(0,19)+"…").title = c.digest;
  }
  /** Bring the chosen card into view inside the list. The page itself never moves. */
  function reveal() {
    const button = list.querySelector('[aria-pressed="true"]');
    if (!button) return;
    const row = list.getBoundingClientRect(), card = button.getBoundingClientRect();
    if (card.left<row.left) list.scrollLeft -= row.left-card.left;
    else if (card.right>row.right) list.scrollLeft += card.right-row.right;
    if (card.top<row.top) list.scrollTop -= row.top-card.top;
    else if (card.bottom>row.bottom) list.scrollTop += card.bottom-row.bottom;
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
      add(label,"b",c.name).title = c.name;
      add(label,"small",c.role+" · "+c.kind);
      add(label,"strong",c.stage);
      if (c.approved) {
        const mark = add(label,"b"," ✓");
        mark.title = "Design approved";
        mark.setAttribute("aria-label",mark.title);
      }
      if (c.needsAttention) add(label,"small","Needs attention").className = "cs-attention";
      const facts = [];
      if (c.stats) facts.push(c.stats.clips.length+" clips");
      if (c.tripo) facts.push("~$"+c.tripo.usdEst.toFixed(2));
      if (facts.length) add(label,"small",facts.join(" · ")).title = "Estimated Tripo cost only";
      if (c.lastRecorded) add(label,"small",c.lastRecorded.slice(0,10)).title = "Last recorded source activity";
      button.onclick = () => {
        if (selected !== c) edits.leave(()=>{
          const next = new URL(location.href);
          next.searchParams.set("id",c.id);
          history.replaceState(history.state,"",next);
          select(c);
        },"open "+c.name);
      };
    }
    layout.querySelector("aside p").textContent = !list.children.length ? "No matches" :
      skipped ? skipped+" unreadable records" : "";
    reveal();
  }
  search.oninput = filter;
  filter();
  select(selected);
}
