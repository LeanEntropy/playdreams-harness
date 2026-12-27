import { drawable, engineName, engineView, otherThree, versions } from "./engine-view.js";
import { godotReady } from "./engine-import.js";
// The stage's switch between the studio's own viewer and a game's effect (client/stage-frame.js),
// or a still picture from its engine (client/engine-view.js), and the badge that says which of them
// drew what is shown. The studio owns all of it. An effect starts
// from a click here and from nothing else, so a reload always recovers from one that hangs.
const TITLE = {
  studio:"Drawn by the studio's own viewer.",
  live:"Drawn by the game's own effect. Springs, items, tints, test poses and overlays are not shown.",
  engine:"Drawn by the game's own engine from the published character. Studio light and camera."
};
const usable = card=>!card.problem && card.values;
const changed = card=>usable(card) && card.fields.some(({key,default:value})=>card.values[key]!==value);
const staged = card=>usable(card) && card.preview?.stage;

/** What the badge says, or "" for a project without extensions. `starting` and `live` are ids. */
export function badgeText({cards,engine,starting,live,three,gameThree,picture,drawing,had}) {
  if (!cards.length) return "";
  const other = card=>changed(card) ? [card.label+" not shown"] : [];
  const waiting = drawing ? ["drawing in "+engineName(engine)] : [];
  if (picture) return [picture,...cards.filter(c=>c.id!==live).flatMap(other),...waiting].join(" · ");
  const parts = live ? ["Drawn by the game's effect","studio lighting"] : ["Studio view"];
  if (starting) return parts[0]+" · starting "+cards.find(c=>c.id===starting).label;
  if (live && otherThree(three,gameThree)) parts.push("may differ in the game");
  parts.push(...cards.filter(c=>c.id!==live).flatMap(other));
  if (engineName(engine) && !had && !drawing) parts.push(`no ${engineName(engine)} picture yet`);
  return [...parts,...waiting].join(" · ");
}

async function viewerFile(path) {
  const answer = await fetch("/art-studio/assets/viewer/three/"+path);
  if (!answer.ok) throw Error("HTTP "+answer.status);
  return answer.text();
}

/**
 * `foot` gets the switch and the badge, above the camera buttons. `beforeStart` ends a
 * comparison, `onLive(on)` follows what the stage shows, and `frame` loads the frame's module on the first click.
 */
export function lookStage({foot,figure,apiFetch,beforeStart,onLive,frame=()=>import("./stage-frame.js")}) {
  const [badge,box,row] = ["p","span","div"].map(tag=>document.createElement(tag));
  badge.className = "cs-badge";
  badge.setAttribute("role","status");
  // Messages go to the Game look tab: on a small stage they would cover the model.
  const note = document.createElement("p");
  note.className = "cs-look-note";
  note.setAttribute("role","status");
  function say(text="",{detail,action}={}) {
    if (note.textContent===text && !detail && !action) return;
    note.textContent = text;
    if (action) note.append(action);
    if (detail) {
      const more = document.createElement("details");
      more.innerHTML = "<summary>Technical detail</summary><code></code>";
      more.children[1].textContent = detail;
      note.append(more);
    }
    render();
  }
  row.className = "cs-look-row";
  foot.prepend(row);
  row.append(box,badge);
  box.className = "cs-look-switch";
  box.setAttribute("role","group");
  box.setAttribute("aria-label","Stage picture");
  let cards = [], engine, model, paused = false, run, moment = {clip:-1,seconds:0,playing:false};
  let advised, rows = new Map(), character, generation;
  const drawn = engineView({figure,apiFetch,onLive,changed:()=>{ drawn.refresh(); if (drawn.shown) say(about()); render(); },
    state:()=>({id:character,engine,generation,model,moment,card:id=>cards.find(c=>c.id===id)}),
    failed:(reason,error)=>{
      studio();
      say(`${engineName(engine)} preview unavailable: ${reason}`,
        {detail:error?.details?.detail,action:error?.code==="CAN_IMPORT" ? godot.offer() : undefined});
    }});
  const about = () => [drawn.warning(),drawn.note()].join(" ").trim();
  const refresh = document.createElement("button");
  refresh.type = "button";
  refresh.textContent = "Refresh";
  refresh.dataset.action = "char_extension_preview";
  refresh.onclick = () => {
    if (!model || paused || godot.importing) return;
    run && studio();
    beforeStart();
    say();
    drawn.draw();
  };

  // Godot is kept ready while the Game look tab is open, so that the first picture is quick.
  let tabbed = false;
  const godot = godotReady({apiFetch,say,state:()=>({character,generation,wanted:tabbed && drawn.picked ? character : "",
    showing:drawn.shown,on:engine==="godot" && !!generation})});

  function render() {
    const text = model ? badgeText({cards,engine,three:model.opened.three,gameThree:run?.gameThree,
      drawing:drawn.busy,had:drawn.any,picture:drawn.shown && drawn.text(),
      ...(drawn.shown ? {live:drawn.shown} : {[run?.live ? "live" : "starting"]:run?.id})}) : "";
    badge.hidden = !text;
    const words = text && note.textContent ? text+" · see Game look" : text;
    if (badge.textContent!==words) badge.textContent = words;
    badge.title = words+". "+(drawn.seen ? TITLE.engine : run?.live ? TITLE.live : TITLE.studio);
    const now = drawn.seen || (run?.live ? run.id : "");
    for (const button of box.children) {
      button.disabled = paused && button.dataset.look!=="";
      if (button===refresh) {
        button.title = button.disabled ? "Not available in Face, Parts and Rig" : "Draw this moment in "+engineName(engine);
        continue;
      }
      button.setAttribute("aria-pressed",String(button.dataset.look===now));
      button.title = button.disabled ? "Not available in Face, Parts and Rig" :
        button.dataset.look==="" ? "The studio's own viewer" :
        drawable(cards.find(c=>c.id===button.dataset.look),engine) ? `The last ${engineName(engine)} picture` : "The game's own effect, live";
    }
    if (run?.live) badge.title += versions(model.opened.three,run.gameThree);
  }
  function buttons() {
    const effects = cards.filter(card=>staged(card) || drawable(card,engine)), still = effects.some(card=>drawable(card,engine));
    box.hidden = !effects.length;
    drawn.picked = still ? effects[0].id : undefined;
    const choices = [["Studio",""],...effects.map(card=>
      [effects.length>1 ? card.label : still ? engineName(engine) : "Game look",card.id])];
    box.replaceChildren(...(effects.length ? choices : []).map(([text,id])=>{
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = text;
      button.dataset.look = id;
      button.onclick = () => !id ? studio() : still ? picture(id) : start(id);
      return button;
    }),...(still ? [refresh] : []));
  }

  /** The last picture of this extension. Without one, the next Refresh draws it. */
  function picture(id) {
    if (!model || paused) return;
    studio();
    if (drawn.show(id)) drawn.refresh();
    say(drawn.shown ? about() : `No ${engineName(engine)} picture yet. Choose Refresh.`);
    render();
  }

  /** Back to the studio's own viewer, with the reason when an effect failed. */
  function studio(reason="") {
    const last = run;
    run = undefined;
    drawn.hide();
    const focused = last?.host?.contains(document.activeElement);
    last?.host?.remove(); // also when the effect was refused before it had a stage
    if (last?.stage) {
      last.stage.stop();
      model.opened.mirror(null);
      if (last.live) {
        model.opened.cover(false);
        onLive(false);
      }
      if (focused) figure.querySelector("canvas")?.focus({preventScroll:true});
    }
    if (!godot.importing) say(reason && "Game look stopped: "+reason);
    render();
  }

  async function start(id) {
    if (!model || paused || run?.id===id) return;
    studio();
    beforeStart();
    const mine = run = {id}, {opened,bytes} = model;
    render();
    try {
      const [module,{createStage}] = await Promise.all([
        apiFetch("plugin/characters/extension-module?id="+encodeURIComponent(id)),frame()]);
      if (run!==mine) return;
      mine.gameThree = module.three;
      const host = mine.host = document.createElement("div");
      host.className = "cs-look";
      figure.querySelector("canvas").after(host); // over the studio picture, under the caption
      let view = opened.view(), own = false;
      const live = task => message => { if (run===mine) task(message); };
      const {clip,seconds} = moment;
      mine.pose = {clip,seconds};
      mine.stage = createStage({host,effect:module.source,glb:bytes,front:opened.front,load:viewerFile,
        values:{...cards.find(c=>c.id===id).values},pose:{clip,seconds},view,
        on:{
          drawn:live(()=>{
            if (mine.live) return;
            mine.live = true;
            host.dataset.live = "";
            opened.cover(true);
            onLive(true);
            render();
          }),
          view:live(next=>{
            own = true;
            try { view = opened.view(next); }
            finally { own = false; }
          }),
          check:live(message=>{ rows.set(id,message.rows); advise(); }),
          fail:live(({error})=>studio(error))
        }});
      opened.mirror(()=>{
        if (own) return;
        const next = opened.view();
        if (JSON.stringify(next)===JSON.stringify(view)) return;
        view = next;
        mine.stage.view(next.eye,next.target);
      });
    } catch (error) {
      if (run===mine) studio(error?.message || "The effect could not be read.");
    }
  }

  function advise() {
    advised?.replaceChildren(...cards.filter(staged).flatMap(({id,label})=>
      (rows.get(id) ?? [{ok:true,text:"not checked yet. Choose Game look on the stage to check it."}])
        .map(({ok,text})=>{
          const line = document.createElement("p");
          line.textContent = label+": "+text;
          if (!ok) line.dataset.level = "warning";
          return line;
        })));
  }

  return {
    studio,
    /** This character's extensions, as the settings panel read them. */
    cards(next,name,on={}) {
      studio();
      drawn.clear();
      ({id:character,generation} = on);
      cards = next.map(card=>({...card}));
      engine = name;
      buttons();
      render();
      advise();
      if (cards.length) godot.ready();
    },
    /** Whether the Game look tab is the open one. */
    tab(on) {
      tabbed = on;
      godot.ready();
    },
    values(id,next) {
      const card = cards.find(c=>c.id===id);
      if (!card) return;
      card.values = {...next};
      if (run?.id===id) run.stage?.set(card.values);
      drawn.refresh();
      render();
    },
    /** The model on the stage, or nothing while there is none. */
    use(opened,bytes) {
      studio();
      drawn.clear();
      model = opened && {opened,bytes};
      moment = {clip:-1,seconds:0,playing:false};
      rows = new Map();
      render();
      advise();
    },
    pose(clip,seconds,playing=false) {
      moment = {clip,seconds,playing};
      if (drawn.shown) {
        drawn.refresh();
        render();
      }
      if (!run?.stage || (run.pose.clip===clip && run.pose.seconds===seconds)) return;
      run.pose = {clip,seconds};
      run.stage.pose(clip,seconds);
    },
    /** Face, Parts and Rig work on the studio's own model. */
    pause(on) {
      paused = on;
      if (on) studio();
      else render();
    },
    /** Messages about the picture go after this element of the Game look tab. */
    notes(place) { place.after(note); },
    advice(host) { advised = host; advise(); }
  };
}
