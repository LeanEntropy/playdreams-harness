// Companion client: compare-slider, lightbox, the human->AI write-back loop, and
// an index filter + "new since last visit" marker. Zero dependencies besides the
// sibling reply-queue module. Loaded as a CLASSIC script (not type="module") on
// purpose: browsers refuse to run module scripts from a file:// origin (null
// origin), which would silently break the WHOLE file -- offline banner, clipboard
// degrade, sliders, lightbox -- for anyone opening the page as a plain file. The
// reply-queue module is instead pulled in with a guarded dynamic import(), which
// classic scripts can use fine, ONLY on the served (http/https) path -- file://
// has no reply POST anyway (that's exactly the clipboard-copy degrade path below).
(function () {
  "use strict";
  var served = location.protocol === "http:" || location.protocol === "https:";
  // Every write carries the per-server-start session token companion-serve injects into the page
  // it serves (<meta name="pd-companion-token">); the server refuses a write without it.
  var apiHeaders = function () {
    var h = { "Content-Type": "application/json" };
    var m = document.querySelector('meta[name="pd-companion-token"]');
    if (m) h["X-Companion-Token"] = m.getAttribute("content");
    return h;
  };
  if (!served) {
    document.body.classList.add("offline");
    // Persistent up-front banner: the director must know BEFORE giving feedback that a file://
    // open does not save (the send handler also degrades, but only after a click is wasted).
    var ob = document.createElement("div");
    ob.className = "offline-banner";
    ob.textContent = "Offline — opened as a file, so feedback is NOT saved. Run the companion server (node .playdreams/scripts/companion-serve.mjs) and open http://127.0.0.1:4178 to save.";
    document.body.insertBefore(ob, document.body.firstChild);
  }

  // --- reply queue: only needed on the served path (file:// never POSTs a
  // reply). Dynamically imported so the classic script above still runs in
  // full under file://; once loaded, flush replies that failed while the PC
  // was down -- on load and whenever the browser regains connectivity. Manage
  // actions (archive/unarchive/delete) are never queued -- see _companion.md YAGNI.
  var queuedEnqueueReply = null; // set once the served-only dynamic import resolves
  if (served) {
    import("./companion-reply-queue.mjs").then(function (mod) {
      queuedEnqueueReply = mod.enqueueReply;
      var flushReplyQueue = function () {
        mod.flushQueue(window.localStorage, function (payload) {
          return fetch("/api/reply", { method: "POST", headers: apiHeaders(), body: JSON.stringify(payload) })
            .then(function (r) { return r.ok; })
            .catch(function () { return false; });
        });
      };
      flushReplyQueue();
      window.addEventListener("online", flushReplyQueue);
    });
  }

  // --- light/dark theme, persisted (light is default). There is no sidebar to collapse: the
  // navigation is one row in the header. ---
  try {
    if (localStorage.getItem("cd.theme") === "dark") document.body.classList.add("dark");
    var isDark = function () { return document.body.classList.contains("dark"); };
    var syncTT = function () {
      document.querySelectorAll(".tt-opt").forEach(function (o) {
        o.classList.toggle("on", (o.dataset.theme === "dark") === isDark());
      });
    };
    syncTT();
    document.querySelectorAll(".tt-opt").forEach(function (b) {
      b.addEventListener("click", function () {
        document.body.classList.toggle("dark", b.dataset.theme === "dark");
        localStorage.setItem("cd.theme", isDark() ? "dark" : "light");
        syncTT();
      });
    });
  } catch (e) { /* localStorage unavailable — non-fatal */ }

  // --- Home browser fold groups (author/Archived/iteration folders), persisted per stable
  // group id (a slug of the label — see foldSlug in render-companion-site.mjs) so a
  // folded category stays folded across the static-rendered pages.
  try {
    document.querySelectorAll("[data-fold-id]").forEach(function (d) {
      var key = "cd.fold." + d.dataset.foldId;
      var saved = localStorage.getItem(key);
      if (saved !== null) d.open = saved === "1";
      d.addEventListener("toggle", function () { localStorage.setItem(key, d.open ? "1" : "0"); });
    });
  } catch (e) { /* localStorage unavailable — non-fatal */ }

  // --- compare slider: range clips the "after" layer ---
  document.querySelectorAll(".cmp.slider").forEach(function (cmp) {
    var b = cmp.querySelector(".c-b");
    var r = cmp.querySelector(".c-range");
    if (!b || !r) return;
    var apply = function () { b.style.clipPath = "inset(0 0 0 " + r.value + "%)"; };
    r.addEventListener("input", apply); apply();
  });

  // --- lightbox: click any zoomable image to view full size ---
  var lb = document.createElement("div");
  lb.className = "lb";
  var lbImg = document.createElement("img");
  lbImg.alt = "";
  lb.appendChild(lbImg);
  document.body.appendChild(lb);
  document.addEventListener("click", function (e) {
    var t = e.target;
    // Open any image whose (CSS-class) computed cursor is zoom-in. The earlier
    // `t.style.cursor` check read the INLINE style — always "" for class-styled
    // images — so the lightbox never opened; use the computed cursor only.
    if (t.tagName === "IMG" && /zoom-in/.test(getComputedStyle(t).cursor)) {
      lbImg.src = t.src; lb.classList.add("on");
    } else if (t === lb || t === lbImg) {
      lb.classList.remove("on");
    }
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") lb.classList.remove("on"); });

  // --- session pins: click an option image to anchor the next comment there ---
  document.querySelectorAll(".pinwrap > .pin-target").forEach(function (img) {
    img.addEventListener("click", function (e) {
      var fig = img.closest("figure");
      var rev = fig && fig.querySelector(".review");
      if (!rev) return;
      var r = img.getBoundingClientRect();
      var x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      rev.dataset.anchor = JSON.stringify({ x: +x.toFixed(3), y: +y.toFixed(3) });
      var d = img.parentElement.querySelector(".pin.draft");
      if (!d) { d = document.createElement("span"); d.className = "pin draft"; d.textContent = "+"; img.parentElement.appendChild(d); }
      d.style.left = (x * 100) + "%"; d.style.top = (y * 100) + "%";
    });
  });

  // --- write-back: approve / request-changes / comment -> POST /api/reply ---
  document.querySelectorAll(".review").forEach(function (rev) {
    // data-preset: a decision-table row's pre-selected option (never on a design-change row).
    var verdict = rev.dataset.preset || "";
    var rvs = rev.querySelectorAll(".rv");
    rvs.forEach(function (btn) {
      btn.addEventListener("click", function () {
        verdict = (verdict === btn.dataset.v) ? "" : btn.dataset.v;
        rvs.forEach(function (o) { o.classList.toggle("on", o.dataset.v === verdict && verdict !== ""); });
      });
    });
    var send = rev.querySelector(".send");
    var sent = rev.querySelector(".sent");
    var cm = rev.querySelector(".cm");
    // .cm is a <textarea>: Enter inserts a newline (native), Ctrl/Cmd+Enter submits
    // (same path as the send click); auto-grow the box on input, capped at 320px.
    if (cm) {
      cm.addEventListener("input", function () {
        cm.style.height = "auto";
        cm.style.height = Math.min(cm.scrollHeight, 320) + "px";
      });
      cm.addEventListener("keydown", function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); send.click(); }
      });
    }
    send.addEventListener("click", function () {
      var comment = cm ? cm.value.trim() : "";
      if (!verdict && !comment) { sent.textContent = "pick a verdict or type a note"; return; }
      var payload = { scope: rev.dataset.scope, ref: rev.dataset.ref, verdict: verdict, comment: comment, ts: new Date().toISOString() };
      // Your-feedback page: an edit posts an `amends` row (data-amends is the id it
      // edits), preserving the original verdict when none is re-picked; the composer
      // posts an `origin` row. Absent on ordinary review controls -> plain reply.
      if (!verdict && rev.dataset.verdict) payload.verdict = rev.dataset.verdict;
      if (rev.dataset.amends) payload.amends = rev.dataset.amends;
      if (rev.dataset.origin) payload.origin = rev.dataset.origin;
      if (rev.dataset.anchor) { try { payload.anchor = JSON.parse(rev.dataset.anchor); } catch (e2) { /* ignore */ } }
      if (!served) {
        sent.textContent = "offline — run `companion serve`";
        navigator.clipboard && navigator.clipboard.writeText(JSON.stringify(payload)).then(function () {
          sent.textContent = "offline — reply copied to clipboard";
        });
        return;
      }
      send.disabled = true; sent.textContent = "sending…";
      fetch("/api/reply", { method: "POST", headers: apiHeaders(), body: JSON.stringify(payload) })
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function () { sent.textContent = "sent ✓"; })
        .catch(function () {
          // Network error or a non-ok response (e.g. the 502 a dead tunnel/origin
          // produces) -- queue it client-side instead of just showing "failed".
          // queuedEnqueueReply is only set once the served-only dynamic import
          // resolves; a reply that fails in the brief window before it resolves
          // just shows "queued" without actually persisting -- acceptable given
          // how quickly that import settles relative to a user's click.
          if (queuedEnqueueReply) queuedEnqueueReply(window.localStorage, payload);
          sent.textContent = "queued — will send when your machine is back";
        })
        .then(function () { send.disabled = false; });
    });
  });

  // --- Your-feedback withdraw: drop a reply (posts a `withdrawn` amendment row) ---
  // Rides the sibling .review's data-scope/ref/amends. On success the item is
  // removed from the DOM (client echo, D12) so the page reflects it without a
  // rebuild; the next build drops the whole root via resolveFeedback.
  document.querySelectorAll(".fb-withdraw").forEach(function (btn) {
    var rev = btn.closest(".review");
    if (!rev) return;
    if (!served) { btn.disabled = true; btn.title = "run the companion server to withdraw"; return; }
    btn.addEventListener("click", function () {
      if (!window.confirm("Withdraw this feedback? It is dropped from the agent's queue.")) return;
      btn.disabled = true;
      var payload = { scope: rev.dataset.scope, ref: rev.dataset.ref, amends: rev.dataset.amends, withdrawn: true, ts: new Date().toISOString() };
      fetch("/api/reply", { method: "POST", headers: apiHeaders(), body: JSON.stringify(payload) })
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function () { var item = rev.closest(".fb-item"); if (item) item.remove(); })
        .catch(function () { btn.disabled = false; alert("Withdraw failed — is the server running?"); });
    });
  });

  // --- entry management: archive / unarchive / delete -> POST -> rebuild -> reload ---
  // Active entries offer Archive; archived entries offer Unarchive + Delete (delete
  // only AFTER archive — the server enforces this too). These mutate companion
  // sources, so they need the server: opened as a file:// the buttons are disabled.
  document.querySelectorAll(".entry-actions").forEach(function (bar) {
    var id = bar.dataset.id;
    var kind = bar.dataset.kind || "page";
    bar.querySelectorAll(".ea-btn").forEach(function (btn) {
      if (!served) { btn.disabled = true; btn.title = "run the companion server to manage entries"; return; }
      btn.addEventListener("click", function () {
        var action = btn.classList.contains("ea-archive") ? "archive"
          : btn.classList.contains("ea-unarchive") ? "unarchive"
          : btn.classList.contains("ea-delete") ? "delete" : null;
        if (!action) return;
        if (action === "delete" && !window.confirm("Delete this entry permanently? Its source file is removed (recoverable via git).")) return;
        btn.disabled = true;
        var prev = btn.textContent; btn.textContent = "…";
        fetch("/api/" + action, { method: "POST", headers: apiHeaders(), body: JSON.stringify({ id: id, kind: kind }) })
          .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
          .then(function () {
            // Deleting from the entry's own detail page leaves no page to reload — go home.
            if (action === "delete" && !document.body.classList.contains("index")) location.href = "index.html";
            else location.reload();
          })
          .catch(function () { btn.disabled = false; btn.textContent = prev; alert("Action failed — is the server running?"); });
      });
    });
  });

  // --- index: filter + "new since last visit" ---
  var filter = document.querySelector(".filter");
  if (filter) {
    var run = function () {
      var q = filter.value.toLowerCase();
      document.querySelectorAll("[data-search]").forEach(function (el) {
        el.style.display = el.dataset.search.indexOf(q) >= 0 ? "" : "none";
      });
    };
    filter.addEventListener("input", run);
  }
  try {
    var KEY = "companion:lastVisit";
    var last = localStorage.getItem(KEY) || "";
    document.querySelectorAll(".entry[data-ts]").forEach(function (el) {
      if (last && el.dataset.ts > last) {
        var head = el.querySelector(".entry-head");
        if (head) { var n = document.createElement("span"); n.className = "new"; n.textContent = "new"; head.appendChild(n); }
      }
    });
    if (document.body.classList.contains("index")) localStorage.setItem(KEY, new Date().toISOString());
  } catch (e) { /* localStorage unavailable — non-fatal */ }
})();
