// Hook script template (config "hookScript"). Injected after the game is ready; it maps the sampler's small
// interface onto your game's OWN test hooks. Every pose must come from normal movement rules (walk, steer,
// moor, jump...), never a teleport into a spot the player could not reach. Keep it in the project, not the game build.
//
// Required:  samplePose(req) -> { ok: true, pose: {...numbers} } | { ok: false, reason: "short-reason" }
//              req = { seed, stratum, params, attempt, u: [0..1)*, camera: {yaw,pitch,distance}, hour, place }
//            advanceTime(ms)          deterministic fixed-step advance + render
// Optional:  setup(args) -> place    one-time setup; the result is stored in every replay record
//            setTime(hour)           time of day
//            setCamera(yaw, pitch, distance)
//            validate() -> { ok, reason }   re-check after settling (still on valid ground, not clipping...)
//            state() -> object       compact game state for the record
//            <probe>() -> { flag, ... }    named in config "probes" (e.g. a far-foliage brightness probe)
(() => {
  const G = window.__GAME_TEST__;
  window.__POSTCARD__ = {
    setup(args) {
      return G.describeArea ? G.describeArea(args) : null; // e.g. { start, end } of the playable area
    },
    async samplePose(req) {
      // Example: start at a spawn picked from u[0], walk forward u[1]-scaled ms with the real input path.
      const spawn = G.spawnPoints()[Math.floor(req.u[0] * G.spawnPoints().length)];
      G.respawn(spawn);
      G.injectInput("up", { ms: 500 + req.u[1] * 2500 });
      const s = JSON.parse(G.renderGameToText());
      if (!s.player?.grounded) return { ok: false, reason: "not-grounded" };
      return { ok: true, pose: { x: s.player.x, z: s.player.z } };
    },
    setTime: (h) => G.setTime?.(h),
    setCamera: (yaw, pitch, distance) => G.setCamera?.(yaw, pitch, distance),
    advanceTime: (ms) => G.advanceTime(ms),
    validate() {
      const s = JSON.parse(G.renderGameToText());
      return s.player?.grounded ? { ok: true } : { ok: false, reason: "fell" };
    },
    state: () => JSON.parse(G.renderGameToText()),
  };
})();
