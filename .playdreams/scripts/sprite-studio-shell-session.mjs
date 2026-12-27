// The inline script of every studio page that signs its tab in (window.SS_READY, window.SS_PAGE).
// `code` is the page's own sign-in code after a form post. It runs in the
// browser; `keeper` is the address of the studio's service worker.
const LIMIT_MS = 4000;
const SIGN_IN_LIMIT_MS = 15000;
export const sessionScript = (
  keeper,
  code,
) => `  // studio_open's single-use bootstrap code arrives in this page itself (Windows) or as ?code=, which
  // is stripped from the address bar at once. It is traded for { linkToken, pageKey } over
  // POST /api/bootstrap. Those two are never in a
  // URL or in anything the browser saves, since all of that is on disk, where a game's own code can
  // read it: they are in this page's memory (SS_PAGE) and in that of the studio's service worker,
  // which gives them back to this same tab after a reload or a move to Keys or Settings
  // (session-keeper.js). sessionStorage has only the tab's random id and the generation. Page
  // fetches wait on SS_READY. A reused code reads "this link was already used". The generation is
  // the host's hex nonce: kept as the string it is (a Number() of it is NaN and the chat never starts).
  const q = new URLSearchParams(location.search);
  const given = ${JSON.stringify(code ?? null)};
  const code = given ?? q.get("code");
  // Also after a form post: a reload is then a plain one, and the browser does not ask to send it again.
  if (code !== null) { q.delete("code"); const s = q.toString(); history.replaceState(null, "", location.pathname + (s ? "?" + s : "") + (location.hash ?? "")); }
  const workers = globalThis.navigator?.serviceWorker;
  const keeper = workers ? workers.register("${keeper}").then(async (reg) => {
    const w = reg.active ?? reg.waiting ?? reg.installing;
    if (w.state !== "activated") await new Promise((done) => w.addEventListener("statechange", () => { if (w.state === "activated" || w.state === "redundant") done(); }));
    return reg;
  }).catch(() => null) : (async () => null)();
  const tab = () => sessionStorage.getItem("ssTab");
  let reg = null;
  // No answer from the worker in this time counts as none, so no page waits for ever. Each page load
  // waits for the worker once: for keys that it gives back, or for its word that it has new ones.
  const inTime = (answer) => Promise.race([answer, new Promise((done) => setTimeout(done, ${LIMIT_MS}))]);
  const keep = (ports = []) => { if (window.SS_PAGE && tab()) reg?.active?.postMessage({ op: "put", tab: tab(), keys: { ...window.SS_PAGE } }, ports); };
  // -> true once the worker has the keys: from then on the page can be left or reloaded.
  const hold = (keys) => { window.SS_PAGE = Object.freeze(keys); return inTime(keeper.then((r) => {
    reg = r;
    if (!reg?.active) return false;
    return new Promise((done) => { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => done(true); keep([port2]); });
  })); };
  const recall = async () => {
    const id = tab();
    if (!id) return null;
    return inTime(keeper.then((r) => {
      reg = r;
      if (!reg?.active) return undefined;
      return new Promise((done) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = (e) => done(e.data);
        reg.active.postMessage({ op: "get", tab: id, generation: sessionStorage.getItem("ssGen") }, [port2]);
      });
    }));
  };
  // The browser ends an idle worker: it gets the keys again just before this page goes.
  globalThis.addEventListener?.("pagehide", () => keep());
  workers?.addEventListener?.("message", (e) => { if (e.data?.op === "lend" && window.SS_PAGE?.pageKey) e.ports[0].postMessage({ ...window.SS_PAGE }); });
  workers?.startMessages?.();
  // The host refused the page key (this tab outlived it): a reload must not bring it back.
  window.SS_DROP_PAGE_KEY = () => hold({ ...window.SS_PAGE, pageKey: null });
  // A tab opened without a code (a bookmark, a restored tab, a copied address) and with no
  // session from an earlier exchange has none: say so, instead of letting every fetch go out
  // tokenless and come back BAD_TOKEN. A capture's own browser is given SS_PAGE before the page loads.
  const NO_SESSION = { ok: false, code: "NO_SESSION", error: "this tab has no studio session: ask Jen to open the studio again (studio_open), or run node .playdreams/scripts/studio.mjs open" };
  const NO_ANSWER = { ok: false, code: "NO_SESSION", error: "your browser did not give this tab its sign-in back: ask Claude to open the studio again, or run node .playdreams/scripts/studio.mjs open" };
  const LEFT_EARLY = { ok: false, code: "NO_SESSION", error: "this page was reloaded or left before it had signed in, and its link works only once: ask Claude to open the studio again, or run node .playdreams/scripts/studio.mjs open" };
  const NOT_KEPT = "You are signed in on this page only, because your browser did not store the sign-in. If you reload or open another studio page, open the studio again.";
  // Set while a sign-in runs, so that the page after a reload in that time can say what went wrong.
  const early = !code && sessionStorage.getItem("ssSigningIn") !== null;
  if (code) sessionStorage.setItem("ssSigningIn", "1"); else sessionStorage.removeItem("ssSigningIn");
  window.SS_READY = window.SS_PAGE ? (async () => ({ ok: true }))() : !code ? recall().then((keys) => {
    if (!keys?.linkToken) return early ? LEFT_EARLY : keys === undefined ? NO_ANSWER : NO_SESSION;
    hold(keys); return { ok: true }; }) : fetch("/api/bootstrap", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }), cache: "no-store", signal: globalThis.AbortSignal?.timeout(${SIGN_IN_LIMIT_MS}) })
    .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok || !j.ok) return { ok: false, code: j.code ?? "ERROR", error: j.error ?? "the studio refused this link" };
      sessionStorage.setItem("ssGen", String(j.generation));
      sessionStorage.setItem("ssTab", Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16)).join("-"));
      // The session that opened this tab: its chat goes there (studio-chat-target.js). Routing only.
      if (j.openerLinkId) sessionStorage.setItem("ssOpener", j.openerLinkId); else sessionStorage.removeItem("ssOpener");
      const kept = await hold({ linkToken: j.linkToken, pageKey: j.pageKey, generation: j.generation });
      return kept ? { ok: true } : { ok: true, warning: NOT_KEPT }; })
    .catch(() => ({ ok: false, code: "UNREACHABLE", error: "the studio did not answer: ask Claude to open the studio again, or run node .playdreams/scripts/studio.mjs open" }));
  // A link clicked before that would leave the page without its session. No other listener hears that
  // click (studio-ui.js navigates by itself): the link is clicked again as soon as the page can be left.
  let waiting = true, clicked = null;
  window.SS_READY.then((r) => {
    waiting = false;
    // A reload cancels the request, which looks like no answer: the note stays for the next page.
    if (code && r.code !== "UNREACHABLE") sessionStorage.removeItem("ssSigningIn");
    if (r.ok && !r.warning) clicked?.click(); // else this page says what is wrong
  });
  globalThis.addEventListener?.("click", (e) => {
    const a = waiting && !e.button && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.target?.closest?.("a[href]");
    if (!a || a.origin !== location.origin || (a.target && a.target !== "_self")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    clicked = a;
  }, true);
`;
