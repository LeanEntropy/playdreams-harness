// The stage's still pictures from the game's own engine, the open Unity editor or Godot. One is
// drawn for each click on Refresh and never by itself. After a change to the values it is dimmed and says
// so. After a change to the clip, the time, the camera or the stage's size, the studio's own model takes
// its place, to aim with. The two are never seen together: that looks like a double image.
const NAMES = {unity:"Unity",godot:"Godot"};
const FILE = {unity:"prefab",godot:"scene"};
const SMALL = 64, LARGE = 1600;
export const engineName = engine => NAMES[engine];
/** Whether the engine can draw this card's extension. */
export const drawable = (card,engine) => !card.problem && !!card.values && !!card.preview?.[FILE[engine]];

/** The game's own three.js version, when it is not the studio's. */
export const otherThree = (three,gameThree) => /^\d+\.\d+/.exec(gameThree ?? "")?.filter(game=>game!=="0."+three)[0];
/** The technical half of the badge for a live effect, for its tooltip. */
export const versions = (three,gameThree,game=otherThree(three,gameThree)) =>
  ` Studio light and camera, three.js 0.${three}.`+(game ? ` The game uses three.js ${game}.` : "");

/** What the badge says about one picture. `stale` is what changed since: "values", "view" or nothing. */
export function pictureText({engine,version,project,at,model},stale) {
  if (stale==="view") return `Studio view · ${NAMES[engine]} picture out of date, choose Refresh`;
  const who = engine==="unity" ? "Unity editor" : ["Godot",/^\d+\.\d+/.exec(version ?? "")?.[0]].filter(Boolean).join(" ")+
    (project ? ` (game made with ${project})` : "");
  const time = new Date(at).toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit"});
  const which = model.state==="current" ? "published "+model.used :
    model.state==="older" ? `older model ${model.used}, newest ${model.newest}` : "model not identified";
  return [...(stale ? ["Out of date"] : []),who,time,which].join(" · ");
}

/** The figure's size in the range the route takes, with its shape kept. */
export function pictureSize(width,height) {
  const scale = Math.min(1,LARGE/Math.max(width,height,1));
  return [width,height].map(n=>Math.min(LARGE,Math.max(SMALL,Math.round(n*scale))));
}

/**
 * `state()` gives what the stage shows now: { id, engine, model, card(id), moment }, and `changed()`
 * hears every change here. `failed(reason, answer)` brings the studio's view back.
 */
export function engineView({figure,apiFetch,state,changed,failed,onLive}) {
  const pictures = new Map();
  let picked, shown, asked, host;

  const ask = id => {
    const {model,card,moment} = state(), {eye,target} = model.opened.view();
    const box = figure.querySelector("canvas"), [width,height] = pictureSize(box.clientWidth,box.clientHeight);
    return {extension:id,values:{...card(id).values},clip:model.opened.clips?.[moment.clip]?.name ?? "",
      seconds:moment.clip<0 ? 0 : moment.seconds,eye:[...eye],target:[...target],width,height};
  };
  const keyOf = ({values,...view}) => ({values:JSON.stringify(values),view:JSON.stringify(view)});
  const stale = id => {
    const now = keyOf(ask(id)), {key} = pictures.get(id);
    return key.view!==now.view ? "view" : key.values!==now.values ? "values" : undefined;
  };

  function refresh() {
    if (!shown) return;
    const old = stale(shown), {opened} = state().model;
    if (old===host.dataset.stale) return;
    const was = host.dataset.stale==="view", now = old==="view";
    if (old) host.dataset.stale = old;
    else host.removeAttribute("data-stale");
    if (was===now) return;
    opened.cover(!now);
    onLive(!now);
  }
  function hide() {
    if (!shown) return;
    const {opened} = state().model;
    shown = undefined;
    host.remove();
    opened.mirror(null);
    opened.cover(false);
    onLive(false);
  }
  function show(id) {
    hide();
    picked = id;
    if (!pictures.has(id)) return false;
    const {opened} = state().model;
    shown = id;
    host = document.createElement("div");
    host.className = "cs-look cs-picture";
    host.dataset.live = "";
    host.append(pictures.get(id).image);
    figure.querySelector("canvas").after(host);
    opened.cover(true);
    opened.mirror(()=>changed());
    onLive(true);
    return true;
  }

  return {
    get shown() { return shown; },
    /** The picture on the stage now. One of an earlier view is kept, but the studio's model is shown. */
    get seen() { return shown && stale(shown)!=="view" ? shown : ""; },
    get any() { return pictures.size>0; },
    get busy() { return !!asked; },
    get picked() { return picked; },
    set picked(id) { picked = id; },
    text:()=>pictureText(pictures.get(shown),stale(shown)),
    warning:()=>pictures.get(shown).model.warning ?? "",
    note:()=>pictures.get(shown).note ?? "",
    refresh, hide, show,
    /** Forget everything: another character, model or project. */
    clear() {
      hide();
      pictures.clear();
      asked = undefined;
    },
    async draw() {
      const {id,engine,model,moment} = state();
      if (moment.playing) model.opened.player.toggle(); // a still of a moving clip is out of date at once
      const mine = asked = {}, wanted = ask(picked), key = keyOf(wanted), extension = picked;
      changed();
      try {
        const answer = await apiFetch("plugin/characters/extension-preview",{method:"POST",
          generation:state().generation,body:{id,...wanted}});
        const image = document.createElement("img");
        image.alt = `${NAMES[engine]} picture`;
        image.src = answer.image;
        await image.decode?.();
        if (asked!==mine) return; // a newer request, or another character
        asked = undefined;
        const {image:_data,...rest} = answer;
        pictures.set(extension,{...rest,image,key});
        show(extension);
        refresh();
        changed();
      } catch (error) {
        if (asked!==mine) return;
        asked = undefined;
        failed(error?.message || "The picture could not be read.",error);
      }
    }
  };
}
