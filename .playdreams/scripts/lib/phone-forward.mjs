// Keeps the phone's way to this computer open during a live run. The game comes over a port that adb
// forwards through the cable, and adb forgets it when the cable is pulled or its server restarts.
// The app then opens on "Webpage not available".
import { spawnCmd } from "./env-child.mjs";
import { START } from "./phone.mjs";

/** Runs adb without stopping everything else. → what it printed, or null if it failed */
function adbAnswer(adb, args) {
  return new Promise((done) => {
    const child = spawnCmd(adb, args, { stdio: ["ignore", "pipe", "ignore"], timeout: 20_000 });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", () => done(null));
    child.on("close", (code) => done(code === 0 ? out : null));
  });
}

/**
 * Set the forward and set it again whenever it is lost. → stop(), after which it is left alone.
 * `stop.ready` resolves after the first attempt.
 */
export function keepForward({ phone, port, appId, say, run = adbAnswer, every = 1500 }) {
  const adb = (...args) => run(phone.adb, ["-s", phone.serial, ...args]);
  const tcp = `tcp:${port}`;
  let had = false;
  let stopped = false;
  let turn = Promise.resolve();
  let timer;

  async function look() {
    const list = await adb("reverse", "--list");
    // null: the phone is away or adb is starting. The next look finds out.
    if (stopped || list === null || list.includes(`${tcp} ${tcp}`)) return;
    if ((await adb("reverse", tcp, tcp)) === null) return;
    const lost = had;
    had = true;
    if (!lost || stopped || !(await adb("shell", "pidof", appId))?.trim()) return;
    say("the connection to the phone was lost and is back: restarting the app");
    await adb("shell", "am", "force-stop", appId);
    await adb("shell", ...START(appId));
  }
  const again = () => {
    turn = look().then(() => {
      if (!stopped) timer = setTimeout(again, every);
    });
  };
  again();
  const stop = async () => {
    stopped = true;
    clearTimeout(timer);
    await turn;
  };
  return Object.assign(stop, { ready: turn });
}
