// One animation frame at a time and one draw in it, whoever needs the frame: playback, spin or both.
// `turn` moves the camera and says whether spin may go on.
export function frameLoop({request,cancel,ready,draw,turn,onSpin}) {
  let frame, last, player, playing = false, spinning = false, turning = false, drawn = false;
  function stop() {
    cancel(frame);
    frame = last = undefined;
  }
  function schedule() {
    if (!(playing || spinning) || !ready()) stop();
    else frame ??= request(tick);
  }
  function spin(on) {
    if (on===spinning) return;
    spinning = on;
    onSpin(on);
    schedule();
  }
  function tick(now) {
    frame = undefined;
    const elapsed = (now-(last ?? now))/1000;
    last = now;
    drawn = false;
    if (spinning) {
      turning = true;
      const on = turn(elapsed);
      turning = false;
      if (!on) spin(false);
    }
    player.tick(elapsed);
    // A paused or empty player draws nothing.
    if (!drawn) draw();
    schedule();
  }
  return {
    schedule,stop,spin,
    follow(next) { player = next; },
    playing(on) { playing = on; schedule(); },
    drawn() { drawn = true; },
    /** The camera controls announce every turn. That draw belongs to the end of the frame. */
    get turning() { return turning; }
  };
}
