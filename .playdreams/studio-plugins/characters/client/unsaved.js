// Edits that a character switch would lose, and the question that comes first. One list belongs to one
// opened model: start() clears it and the previous list stops working, so a late save changes nothing.
/** `fallback()` is where the focus goes after Discard when the control that asked is gone. */
export function createUnsaved(host,fallback=()=>null) {
  let current, asking, owner;

  function close() {
    asking?.bar.remove();
    asking = null;
  }
  function keep() {
    const {from,bar} = asking, inside = bar.contains(document.activeElement);
    close();
    if (inside && from?.isConnected) from.focus();
  }
  function ask(edits,question) {
    const bar = document.createElement("section");
    bar.className = "cs-unsaved";
    bar.setAttribute("role","group");
    bar.setAttribute("aria-label","Unsaved edits");
    bar.innerHTML = `<b></b><p id="cs-unsaved" role="status"></p>
      <button type="button" data-local aria-describedby="cs-unsaved">Keep editing</button>
      <button type="button" data-local>Discard</button>`;
    bar.querySelector("b").textContent = owner ? owner+" has unsaved edits" : "Unsaved edits";
    const [stay,discard] = bar.querySelectorAll("button");
    stay.onclick = keep;
    discard.onclick = () => {
      if (asking?.bar!==bar) return;
      const {from} = asking, inside = bar.contains(document.activeElement);
      close();
      for (const key of question.keys ?? [...edits.keys()]) edits.delete(key);
      question.next();
      if (!inside) return;
      const lost = () => !document.activeElement?.isConnected || document.activeElement===document.body;
      for (const target of [from,fallback()]) if (lost() && target?.isConnected) target.focus();
    };
    bar.onkeydown = e => {
      if (e.key!=="Escape") return;
      e.stopPropagation?.();
      keep();
    };
    asking = {...question,bar};
    host.prepend(bar);
    refresh(edits);
    stay.focus();
  }
  /** Name what is still unsaved. A save can finish while the question is open. */
  function refresh(edits) {
    if (!asking) return;
    const labels = [...edits].filter(([key])=>!asking.keys || asking.keys.includes(key)).map(([,label])=>label);
    if (!labels.length) return keep();
    asking.bar.querySelector("p").textContent =
      "Unsaved: "+[...new Set(labels)].join(", ")+". Discard and "+asking.target+"?";
  }

  return {
    /** `name` is whose edits these are. */
    start(name) {
      close();
      owner = name;
      const edits = new Map();
      const list = {
        set(key,label,dirty) {
          if (current!==list) return;
          if (dirty) edits.set(key,label);
          else edits.delete(key);
          refresh(edits);
        },
        has:key=>current===list && edits.has(key),
        /** Run `next` now, or after Discard when any of `keys` (all of them by default) is unsaved. */
        leave(next,target,keys) {
          if (current!==list) return;
          if (![...edits.keys()].some(key=>!keys || keys.includes(key))) return next();
          const from = asking?.from ?? document.activeElement;
          close();
          ask(edits,{next,target,keys,from});
        }
      };
      return current = list;
    }
  };
}
