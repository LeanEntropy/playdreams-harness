// launch-wait — gives a big game time to load on the phone. While the last picture is blank and the app
// runs, look again until something is on the screen or the limit for one game start is reached. The new
// picture goes to the end of `walked`, so the verdict over the walk judges the screen the game settled on.
const LOOK_EVERY_MS = 5000;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** `look()` → { isBlank, … } of a new picture, or null when none could be taken. */
export async function waitForContent({
  walked,
  alive,
  look,
  limitMs,
  everyMs = LOOK_EVERY_MS,
  say = () => {},
  sleep = pause,
  now = Date.now,
}) {
  if (!walked.at(-1)?.isBlank) return;
  const end = now() + limitMs;
  let said = false;
  let last = null;
  while (now() < end && alive()) {
    if (!said) say("the screen is still blank: waiting in case the game is loading");
    said = true;
    await sleep(everyMs);
    last = look() ?? last;
    if (last && !last.isBlank) break;
  }
  if (last) walked.push({ label: "loaded", ...last });
}
