/** The files that an import changed: the first few by name. */
const named = ({changed:files,total}) => files.slice(0,2).join(", ")+(total>2 ? ` and ${total-2} more.` : ".");

/**
 * The project's Godot for the stage's pictures. `state()` gives { character, generation, wanted, showing,
 * on }: `wanted` is the character whose Game look tab is open. Opening the tab draws nothing.
 */
export function godotReady({apiFetch,say,state}) {
  let told = "", importing = false;
  function tell(id,more) {
    if (told===id) return;
    told = id;
    apiFetch("plugin/characters/extension-engine",{method:"POST",generation:state().generation,
      body:id ? {open:true,id} : {open:false},...more})
      .catch(()=>{}); // Refresh starts it too, and says what is wrong
  }
  const ready = () => { if (state().on) tell(state().wanted); };
  globalThis.addEventListener?.("pagehide",()=>tell("",{keepalive:true}));
  return {
    ready,
    get importing() { return importing; },
    /** The button that imports. It changes the game's files, so an import only ever runs from its click. */
    offer() {
      const button = document.createElement("button"), {character} = state();
      button.type = "button";
      button.textContent = "Import in Godot";
      button.title = "Does what opening the Godot editor does: writes .import, .uid and .godot files in the game";
      button.onclick = async() => {
        importing = true;
        say("Godot is importing the game. This can take a while.");
        let said;
        try {
          const done = await apiFetch("plugin/characters/extension-import",
            {method:"POST",generation:state().generation,body:{},keyed:true});
          said = `Imported. ${done.total ? "Changed: "+named(done) : "No file changed."} Choose Refresh.`;
        } catch (error) {
          said = `Not imported. ${error?.message || "Try again."}`;
        }
        importing = false;
        told = "";
        ready();
        say(state().character===character && !state().showing ? said : "");
      };
      return button;
    }
  };
}
