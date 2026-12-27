// A small DOM for the client modules that build their panels from markup: elements, simple
// selectors, bubbling events, selects and focus. No layout and no styles: the browser checks in
// harness-patch cover those. installDom() sets the globals and returns the function that removes them.
const VOID = /^(input|img|br|hr)$/i;
const DECODE = { amp:"&", lt:"<", gt:">", quot:'"', nbsp:"\u00a0", deg:"\u00b0" };
const text = s => s.replace(/&(\w+);/g,(all,name)=>DECODE[name] ?? all);
const REFLECT = ["type","min","max","step","pattern","placeholder","name","title","id"];

function matchesOne(el,part) {
  const tests = part.match(/:not\([^)]*\)|:is\([^)]*\)|[.#]?[\w-]+|\[[^\]]+\]/g) ?? [];
  return tests.every(t=>{
    if (t.startsWith(":not(")) return !el.matches(t.slice(5,-1));
    if (t.startsWith(":is(")) return el.matches(t.slice(4,-1));
    if (t[0]===".") return el.className.split(/\s+/).includes(t.slice(1));
    if (t[0]==="#") return el.id===t.slice(1);
    if (t[0]!=="[") return el.localName===t.toLowerCase();
    const [,key,value] = /^\[([\w-]+)(?:="?([^"]*)"?)?\]$/.exec(t);
    return value===undefined ? el.getAttribute(key)!==null : el.getAttribute(key)===value;
  });
}

class Node0 {
  parentNode = null;
  get parentElement() { return this.parentNode; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n===document.body; }
  get #at() { return this.parentNode.childNodes.indexOf(this); }
  get previousSibling() { return this.parentNode?.childNodes[this.#at-1] ?? null; }
  get nextSibling() { return this.parentNode?.childNodes[this.#at+1] ?? null; }
  remove() { if (this.parentNode) this.parentNode.childNodes.splice(this.#at,1); this.parentNode = null; }
  before(...nodes) { this.parentNode.insert(this.#at,nodes); }
  after(...nodes) { this.parentNode.insert(this.#at+1,nodes); }
  replaceWith(...nodes) { this.before(...nodes); this.remove(); }
}
class Text extends Node0 {
  constructor(data) { super(); this.data = String(data); }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
}

export class El extends Node0 {
  constructor(tag) {
    super();
    Object.assign(this,{localName:tag.toLowerCase(),childNodes:[],attrs:new Map(),listeners:{},checked:false,scrollTop:0});
    this.tagName = tag.toUpperCase();
    this.dataset = new Proxy({},{
      get:(_,k)=>this.getAttribute("data-"+k) ?? undefined,
      set:(_,k,v)=>{ this.setAttribute("data-"+k,v); return true; }
    });
    this.style = { setProperty(k,v) { this[k] = v; } };
    if (tag==="select") this.picked = -1;
  }
  insert(at,nodes) {
    for (const node of nodes) {
      const child = node instanceof Node0 ? node : new Text(node);
      if (child.parentNode===this && this.childNodes.indexOf(child)<at) at--;
      child.remove();
      this.childNodes.splice(at++,0,child);
      child.parentNode = this;
    }
    if (this.localName==="select" && this.picked<0 && this.options.length) this.picked = 0;
  }
  append(...n) { this.insert(this.childNodes.length,n); }
  prepend(...n) { this.insert(0,n); }
  insertBefore(n,ref) { ref ? ref.before(n) : this.append(n); }
  replaceChildren(...n) { for (const c of [...this.childNodes]) c.remove(); this.picked = -1; this.append(...n); }
  insertAdjacentHTML(where,html) {
    const box = new El("div");
    box.innerHTML = html;
    const place = {afterbegin:"prepend",beforeend:"append",beforebegin:"before",afterend:"after"}[where];
    this[place](...box.childNodes);
  }
  cloneNode() {
    const copy = new El(this.localName);
    for (const [key,value] of this.attrs) copy.setAttribute(key,value);
    for (const child of this.childNodes) copy.append(child instanceof El ? child.cloneNode() : child.data);
    return copy;
  }
  get children() { return this.childNodes.filter(c=>c instanceof El); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get nextElementSibling() { const all = this.parentNode.children; return all[all.indexOf(this)+1] ?? null; }
  get textContent() { return this.childNodes.map(c=>c.textContent).join(""); }
  set textContent(v) { this.replaceChildren(...(String(v) ? [String(v)] : [])); }
  set innerHTML(html) {
    this.replaceChildren();
    const open = [this];
    for (const [,close,tag,attrs,data] of html.matchAll(/<(\/?)([\w-]+)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g)) {
      const parent = open.at(-1);
      if (data!==undefined) { if (data.trim()) parent.append(text(data)); continue; }
      if (close) { while (open.length>1 && open.pop().localName!==tag.toLowerCase()); continue; }
      const el = new El(tag);
      for (const [,key,a,b,c] of attrs.matchAll(/([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) el.setAttribute(key,text(a ?? b ?? c ?? ""));
      parent.append(el);
      if (!VOID.test(tag)) open.push(el);
    }
    for (const select of this.querySelectorAll("select")) {
      const chosen = select.options.findIndex(o=>o.getAttribute("selected")!==null);
      if (chosen>=0) select.picked = chosen;
    }
  }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  setAttribute(k,v) { this.attrs.set(k,String(v)); }
  removeAttribute(k) { this.attrs.delete(k); }
  toggleAttribute(k,on) { on ? this.setAttribute(k,"") : this.removeAttribute(k); }
  get className() { return this.getAttribute("class") ?? ""; }
  set className(v) { this.setAttribute("class",v); }
  matches(selector) { return selector.split(",").some(s=>{
    const parts = s.trim().split(/\s+(?![^[]*\])/);
    if (!matchesOne(this,parts.pop())) return false;
    let node = this.parentNode;
    while (parts.length) { while (node && !matchesOne(node,parts.at(-1))) node = node.parentNode; if (!node) return false; parts.pop(); node = node.parentNode; }
    return true;
  }); }
  closest(selector) { let n = this; while (n && !n.matches(selector)) n = n.parentNode; return n; }
  contains(node) { while (node && node!==this) node = node.parentNode; return !!node; }
  querySelectorAll(selector) { return this.children.flatMap(c=>[...(c.matches(selector) ? [c] : []),...c.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type,run,{signal,once}={}) {
    const entry = {run,once};
    (this.listeners[type] ??= []).push(entry);
    signal?.addEventListener("abort",()=>{ this.listeners[type] = this.listeners[type].filter(e=>e!==entry); });
  }
  removeEventListener(type,run) { this.listeners[type] = (this.listeners[type] ?? []).filter(e=>e.run!==run); }
  dispatchEvent(event) {
    Object.defineProperty(event,"target",{value:this,configurable:true});
    for (let node = this; node; node = event.bubbles ? node.parentNode : null) {
      node["on"+event.type]?.(event);
      for (const entry of [...(node.listeners[event.type] ?? [])]) {
        if (entry.once) node.removeEventListener(event.type,entry.run);
        entry.run(event);
      }
      if (event.cancelBubble) break;
    }
    return !event.defaultPrevented;
  }
  click() {
    if (this.disabled) return;
    if (this.localName==="input" && this.getAttribute("type")==="checkbox") this.checked = !this.checked;
    this.dispatchEvent(new Event("click",{bubbles:true}));
    if (this.checked!==undefined && this.type==="checkbox") this.dispatchEvent(new Event("change",{bubbles:true}));
  }
  focus() { document.activeElement = this; }
  scrollIntoView() {}
  reportValidity() { return true; }
  get options() { return this.querySelectorAll("option"); }
  add(option) { this.append(option); }
  get selectedOptions() { return [this.options[this.selectedIndex]].filter(Boolean); }
  get selectedIndex() { return this.picked; }
  set selectedIndex(i) { this.picked = i<this.options.length ? i : -1; }
  get length() { return this.options.length; }
  get value() {
    if (this.localName==="select") return this.selectedOptions[0]?.value ?? "";
    return this.typed ?? this.getAttribute("value") ?? (this.localName==="option" ? this.textContent : "");
  }
  set value(v) {
    if (this.localName==="select") this.picked = this.options.findIndex(o=>o.value===String(v));
    else this.typed = String(v);
  }
  get valueAsNumber() { return this.value==="" ? NaN : Number(this.value); }
  get text() { return this.textContent; }
}
for (const key of ["hidden","disabled","open","inert"]) Object.defineProperty(El.prototype,key,{
  get() { return this.getAttribute(key)!==null; },
  set(on) {
    if (this.toggleAttribute(key,!!on)===undefined && key==="open") this.ontoggle?.(new Event("toggle"));
  }
});
for (const key of REFLECT) Object.defineProperty(El.prototype,key,{
  get() { return this.getAttribute(key) ?? ""; },
  set(v) { this.setAttribute(key,v); }
});

export function installDom() {
  const before = {document:globalThis.document,Option:globalThis.Option};
  globalThis.document = {createElement:tag=>new El(tag),createTextNode:data=>new Text(data),body:new El("body"),activeElement:null};
  globalThis.Option = function (label="",value=label) {
    const el = new El("option");
    el.append(label);
    el.setAttribute("value",value);
    return el;
  };
  return () => Object.assign(globalThis,before);
}
/** Set a field and tell its listeners, as a person typing does. */
export function type(input,value,event="input") {
  input.value = value;
  input.dispatchEvent(new Event(event,{bubbles:true}));
}
export const settle = () => new Promise(resolve=>setImmediate(resolve));
/** A request the test answers when it wants to. */
export function deferred() {
  let resolve, reject;
  const promise = new Promise((a,b)=>{ resolve = a; reject = b; });
  return {promise,resolve,reject};
}
