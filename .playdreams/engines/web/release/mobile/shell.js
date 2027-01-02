// The native shell of a PlayDreams Android app. The release command puts it in front of the game's own
// scripts, in the app's copy only: the game's source and its web build never contain it.
//
// It tells the game about the phone, through events on `window`:
//   playdreams:pause   the player left the app. Stop your loop and save here.
//   playdreams:resume  the player is back.
//   playdreams:back    the Back button. Call event.preventDefault() if the game handles it (closing a
//                      menu, for example). Otherwise the app goes to the background, still running.
// Sound needs no code: everything that plays is paused when the player leaves and goes on afterwards.
// What the game itself had stopped stays stopped.
(() => {
  const app = window.Capacitor?.Plugins?.App;
  if (!app) return;

  let away = false;
  const contexts = new Set();
  const media = new Set(); // <audio> and <video> elements that are playing now
  const waiting = new Set(); // what this script stopped, so what it starts again

  const stop = (context) => {
    waiting.add(context);
    context.suspend().catch(() => {});
  };
  const Native = window.AudioContext ?? window.webkitAudioContext;
  if (Native) {
    const Watched = new Proxy(Native, {
      construct(target, args, self) {
        const context = Reflect.construct(target, args, self === Watched ? target : self);
        contexts.add(context);
        context.addEventListener("statechange", () => {
          if (context.state === "closed") contexts.delete(context);
          else if (away && context.state === "running") stop(context);
        });
        return context;
      },
    });
    window.AudioContext = Watched;
    if (window.webkitAudioContext) window.webkitAudioContext = Watched;
  }

  const forget = (event) => media.delete(event.target);
  const { play } = HTMLMediaElement.prototype;
  HTMLMediaElement.prototype.play = function () {
    if (away) {
      waiting.add(this);
      return Promise.resolve();
    }
    media.add(this);
    this.addEventListener("pause", forget);
    this.addEventListener("ended", forget);
    return play.call(this);
  };

  const tell = (name, options) => window.dispatchEvent(new CustomEvent(`playdreams:${name}`, options));

  app.addListener("pause", () => {
    if (away) return;
    tell("pause");
    away = true;
    for (const context of contexts) if (context.state === "running") stop(context);
    // Elements that play by themselves (autoplay) never went through play().
    for (const el of [...media, ...document.querySelectorAll("audio, video")])
      if (!el.paused) {
        waiting.add(el);
        el.pause();
      }
  });

  app.addListener("resume", () => {
    if (!away) return;
    away = false;
    for (const sound of waiting)
      (sound instanceof HTMLMediaElement ? sound.play() : sound.resume()).catch(() => {});
    waiting.clear();
    tell("resume");
  });

  app.addListener("backButton", () => {
    if (tell("back", { cancelable: true })) app.minimizeApp()?.catch?.(() => {});
  });
})();
