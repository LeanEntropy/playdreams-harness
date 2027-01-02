// The Game look tab: one card per studio extension, drawn from its field list and saved per character.
// Nothing here knows any extension or runs its code. `look` hears which there are and every value.
export async function hasExtensions(apiFetch) {
  try { return (await apiFetch("plugin/characters/extensions")).extensions.length>0; }
  catch { return false; } // the rest of the studio works without them
}

export function extensionsPane(panel,id,apiFetch,edits,look) {
  const query = "id="+encodeURIComponent(id);
  const read = () => apiFetch("plugin/characters/extension-values?"+query);
  panel.innerHTML = `<h2>Game look</h2><small>Settings for this game's own effects.</small><div>Loading settings...</div>`;
  const list = panel.querySelector("div");
  look?.notes?.(panel.querySelector("small"));
  read().then(({extensions,engine,generation})=>{
    if (!panel.contains(list)) return; // another character was opened meanwhile
    const shown = card=>!card.problem && card.preview;
    panel.querySelector("small").textContent += extensions.some(card=>shown(card)?.stage) ?
      " Choose Game look on the stage to see them on the model." : extensions.some(shown) ?
        " Choose Refresh on the stage to see them in a picture from the game's engine." : " The 3D stage does not show them.";
    look?.cards(extensions,engine,{id,generation});
    list.replaceChildren(...extensions.map(card=>card.problem ? problemCard(card) : valuesCard(card,generation)));
  }).catch(()=>{
    list.innerHTML = `<p data-level="warning">The settings cannot be read.</p><button type="button" data-local>Try again</button>`;
    list.querySelector("button").onclick = () => extensionsPane(panel,id,apiFetch,edits,look);
  });

  function shell(card) {
    const box = document.createElement("section");
    box.innerHTML = `<h3></h3>`;
    box.querySelector("h3").textContent = card.label;
    return box;
  }
  function problemCard(card) {
    const box = shell(card), text = document.createElement("p");
    text.textContent = card.problem;
    text.dataset.level = "warning";
    box.append(text);
    return box;
  }

  function valuesCard(card,generation) {
    const box = shell(card), key = "ext:"+card.id, {fields} = card;
    // The controls only show these: a slider would round a value that lies between two of its steps.
    const values = {...card.values};
    let saved = card.saved && {...card.values}, {previous} = card;
    box.insertAdjacentHTML("beforeend",`<fieldset><div></div>
      <button type="button" data-action="char_draft">Save</button>
      <button type="button" data-action="char_draft">Use defaults</button></fieldset>
      <small role="status"></small><button type="button" data-local hidden>Read again</button>`);
    const form = box.querySelector("fieldset"), status = box.querySelector("small");
    const [save,reset,again] = box.querySelectorAll("button");
    form.setAttribute("aria-label",card.label);
    const shows = fields.map(field=>{
      const {row,show} = control(field,value=>{ values[field.key] = value; changed(); });
      form.querySelector("div").append(row);
      return () => show(values[field.key]);
    });
    const show = () => {
      shows.forEach(run=>run());
      look?.values(card.id,values);
    };
    function mark() {
      const opened = saved ?? card.values;
      const dirty = fields.some(({key})=>values[key]!==opened[key]);
      edits.set(key,card.label,dirty);
      // A first save writes the defaults too, and a noted record is brought up to date.
      save.disabled = !generation || !(dirty || !saved || card.note);
      return dirty;
    }
    function rest() {
      status.textContent = card.note ?? (saved ? "Saved" : "Not saved: the game uses its own default");
    }
    function changed() {
      show();
      if (mark()) status.textContent = "Unsaved changes";
      else rest();
    }
    reset.onclick = () => {
      for (const field of fields) values[field.key] = field.default;
      changed();
    };
    again.onclick = () => edits.leave(async()=>{
      form.disabled = again.disabled = true;
      try {
        const answer = await read(), next = answer.extensions.find(e=>e.id===card.id);
        if (!next) throw Error();
        box.replaceWith(next.problem ? problemCard(next) : valuesCard(next,answer.generation));
      } catch {
        form.disabled = again.disabled = false;
        mark(); // Discard cleared the edit, but its values are still here
        status.textContent = "The settings cannot be read. Try again.";
      }
    },"read the saved "+card.label+" settings",[key]);
    save.onclick = async() => {
      form.disabled = true;
      status.textContent = "Saving...";
      try {
        const answer = await apiFetch("plugin/characters/extension-values?"+query+"&extension="+encodeURIComponent(card.id),
          {method:"POST",generation,body:{previous,values}});
        ({previous} = answer);
        card.note = answer.note;
        saved = {...values};
        again.hidden = true;
        mark();
        rest();
      } catch (error) {
        status.textContent = "Not saved. "+(error?.message || "Check the edit target and try again.");
        again.hidden = error?.code!=="STALE";
      } finally { form.disabled = false; }
    };
    show();
    mark();
    rest();
    return box;
  }
}

/** One labelled control: the input is the first thing in its label that a label can name, which an
 *  <output> would be too. Labels and options come from the extension file, so they are only ever text. */
function control(field,set) {
  const row = document.createElement("label");
  if (field.type==="choice") {
    row.innerHTML = `<b></b><select data-action="char_draft"></select>`;
    const select = row.querySelector("select");
    for (const option of field.options) select.add(new Option(option));
    select.onchange = () => set(field.options[select.selectedIndex]);
    row.querySelector("b").textContent = field.label;
    return {row,show(value) { select.selectedIndex = field.options.indexOf(value); }};
  }
  row.innerHTML = field.type==="range" ? `<b></b><span></span><input data-action="char_draft" type="range">` :
    field.type==="toggle" ? `<b></b><input data-action="char_draft" type="checkbox">` :
    `<b></b><input data-action="char_draft" type="color">`;
  row.querySelector("b").textContent = field.label;
  const input = row.querySelector("input"), number = row.querySelector("span");
  if (field.type==="toggle") {
    input.onchange = () => set(input.checked);
    return {row,show(value) { input.checked = value; }};
  }
  if (number) {
    input.min = field.min;
    input.max = field.max;
    input.step = field.step ?? "any";
  }
  input.oninput = () => set(number ? input.valueAsNumber : input.value);
  return {row,show(value) {
    input.value = value;
    if (!number) return;
    number.textContent = String(+value.toFixed(6));
    input.setAttribute("aria-valuetext",number.textContent);
  }};
}
