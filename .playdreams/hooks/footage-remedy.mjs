// The extra turn-end remedy a FOOTAGE-DERIVED build owes when playerDriven/artWired are the missing
// records — engine-aware, because the player-driven producer differs by engine. `--run` launches a
// Godot scene and is Godot-ONLY (player-driven-cli.mjs); every other engine has no headless scene
// runner here, so it captures an idle burst via its `<engine>-capture` skill and feeds those PNGs to
// the authoritative `--frames` check. art-wired's engine-binding half (`--project <gameDir>`, which
// reads what the scenes actually load) applies to every engine, so that clause is common.
export function footageRemedy(engine) {
  const playerDriven =
    engine === "godot"
      ? "`node .playdreams/scripts/player-driven.mjs --run --record`"
      : "`node .playdreams/scripts/player-driven.mjs --frames <8 idle PNGs> --record` " +
        `(\`--run\` is Godot-only; capture the idle burst via the ${engine ?? "engine"}-capture skill)`;
  return (
    ` This is a footage-derived build, so it ALSO owes: ${playerDriven} ` +
    "(the shipped game must be player-driven, not self-playing) and " +
    "`node .playdreams/scripts/art-wired.mjs --slots <slots.json> --provenance <art-provenance.json> " +
    "--project <gameDir> --record` (no slot may still hold greybox)."
  );
}
