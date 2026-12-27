// The page's side of the Game look frame (plan 2026-12-23, 3.4): the modules it sends, the messages
// it believes and the watchdog. No DOM, no request and no write in here: the caller hands in how to
// read a viewer file, and hears only the callbacks below. Everything a frame says is untrusted.
import { importsIn } from "./module-imports.js";

export const STUDIO_LIGHT = {sky:0xdedcd6,ground:0x8d8a84,hemi:1.6,sun:0xffffff,sunI:2.2,dir:[2,4,3],bg:0xcfcdc7,exp:1};
export const BEAT = 250;
const SILENT = 2500, START = 10000;
const ADDONS = "examples/jsm/";
const CORE = ["build/three.module.js",ADDONS+"loaders/GLTFLoader.js",ADDONS+"controls/OrbitControls.js"];
// The viewer's three.js files import at the start of a line.
const LINE = /^((?:import|export)\b[^'"();=]*?\bfrom\s*|import\s*)(["'])([^"'\n]+)\2/gm;
const shown = name => String(name).replace(/[^\w:/.@-]/g,"").slice(0,120);

/** The viewer file a bare import means, or null: three and three/addons only. */
function fileOf(name) {
  if (name==="three") return "build/three.module.js";
  const addon = /^three\/addons\/((?:[\w-]+\/)*[\w.-]+\.js)$/.exec(name)?.[1];
  return addon && !addon.includes("..") ? ADDONS+addon : null;
}

function resolve(from,name) {
  if (!/^\.\.?\//.test(name)) return fileOf(name);
  const parts = from.split("/").slice(0,-1);
  for (const step of name.split("/")) {
    if (step==="..") { if (!parts.length) return null; parts.pop(); }
    else if (step!==".") parts.push(step);
  }
  const path = parts.join("/");
  return /^(build|examples\/jsm)\/[\w./-]+\.js$/.test(path) ? path : null;
}

/**
 * Every three.js file the frame needs, once each, and the effect: { files: { path: text }, effect }.
 * Neither a relative nor a bare import works from a blob, so each becomes "stage:<path>", which the
 * frame swaps for that file's own address. No import map: it is an inline script, and the frame's
 * policy allows none but its own. `load(path)` reads one viewer file as text.
 */
export async function collectModules(source,load) {
  const files = {}, queue = [];
  function want(path) {
    if (!Object.hasOwn(files,path)) { files[path] = null; queue.push(path); }
    return "stage:"+path;
  }
  CORE.forEach(want);
  let effect = "", from = 0;
  for (const {name,start,end} of importsIn(source)) {
    const path = fileOf(name);
    if (!path) throw Error(`The effect imports "${shown(name)}". It may import only three and three/addons.`);
    effect += source.slice(from,start)+JSON.stringify(want(path));
    from = end;
  }
  effect += source.slice(from);
  while (queue.length) {
    const path = queue.shift();
    let text;
    try { text = await load(path); }
    catch { throw Error(`The studio's three.js has no "${shown(path)}".`); }
    files[path] = text.replace(LINE,(whole,head,quote,name)=>{
      const target = resolve(path,name);
      if (!target) throw Error(`The viewer file ${path} imports "${shown(name)}", which the frame cannot load.`);
      return head+quote+want(target)+quote;
    });
    if (/(?:\bfrom\s*|\bimport\s*\(?\s*)["']\.\.?\//.test(files[path].replace(/^\s*\*.*$/gm,"")))
      throw Error(`The viewer file ${path} has an import the frame cannot load.`);
  }
  return {files,effect};
}

const plain = (value,most) => String(value).replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu," ").trim().slice(0,most);
const point = p => Array.isArray(p) && p.length===3 && p.every(n=>Number.isFinite(n) && Math.abs(n)<=1e6);
const MESSAGES = {
  hello:()=>({}), ready:()=>({}), drawn:()=>({}),
  pong:({n})=>Number.isSafeInteger(n) ? {n} : null,
  view:({eye,target})=>point(eye) && point(target) && eye.some((n,i)=>n!==target[i]) ?
    {eye:[...eye],target:[...target]} : null,
  check:({rows})=>Array.isArray(rows) ? {rows:rows.slice(0,16).map(row=>({ok:row?.ok===true,
    text:typeof row?.text==="string" ? plain(row.text,200) : ""}))} : null,
  fail:({error})=>({error:typeof error==="string" && plain(error,300) || "The effect failed."})
};

/** One message from a frame as plain checked data, or null. Text in it is for textContent only. */
export function readMessage(data) {
  try {
    if (data?.pd!=="stage" || typeof data.op!=="string" || !Object.hasOwn(MESSAGES,data.op)) return null;
    const {op} = data, rest = MESSAGES[op](data);
    return rest && {op,...rest};
  } catch { return null; }
}

/**
 * One frame's life: init goes out once, on its first hello; then only its checked messages come in.
 * `on` holds ready, drawn, view, check and fail. fail comes at most once and ends the link.
 */
export function stageLink({source,send,init,on,now=()=>performance.now()}) {
  const born = now();
  let started = false, ended = false, asked = 0, answered = born, last = born;
  function end(error) {
    if (ended) return;
    ended = true;
    on.fail?.({op:"fail",error});
  }
  return {
    receive(event) {
      if (ended || event.source!==source() || event.origin!=="null") return;
      const message = readMessage(event.data);
      if (!message) return;
      if (message.op==="hello") {
        if (started) return;
        started = true;
        answered = now();
        send(init());
      } else if (message.op==="pong") {
        if (message.n===asked) answered = now();
      } else if (message.op==="fail") end(message.error);
      else if (started) on[message.op]?.(message);
    },
    beat() {
      if (ended) return;
      const at = now();
      // The page itself was asleep or busy: that silence is not the frame's.
      if (at-last>1000) answered = at;
      last = at;
      if (!started) {
        if (at-born>START) end("The preview did not start.");
        return;
      }
      if (at-answered>=SILENT) return end("The effect stopped answering, so the studio closed it.");
      send({op:"ping",n:++asked});
    },
    /** The frame element's load event: the first is its own page, any later one is somewhere else. */
    loaded() {
      if (this.seen) end("The effect left its page, so the studio closed it.");
      this.seen = true;
    },
    end() { ended = true; }
  };
}
