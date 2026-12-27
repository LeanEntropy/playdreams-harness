// The page's styles: pageCss for the header, Settings and the empty library, layoutCss for the
// character list, the stage and the inspector. Shared tokens only, so the dark theme follows.
import { narrowCss } from "./styles-narrow.js";

export const pageCss = `
    .cs-stage {--clay:var(--accent);--edge:var(--line);--base:var(--surface);container-type:inline-size}
    .cs-stage h2 {margin:0;font-size:18px;font-weight:600;color:var(--ink)}
    .cs-stage .screen-head {flex-wrap:wrap}
    .cs-settings[open] summary.btn {background:var(--accent);color:var(--on-accent)}
    .cs-destination {display:flex;align-items:center;gap:12px 30px;flex-wrap:wrap;padding:10px 14px;
      background:var(--surface);margin-bottom:12px;font-size:13px}
    .cs-destination[hidden] {display:none}
    .cs-destination b,.cs-destination code {display:block;color:var(--ink);overflow-wrap:anywhere}
    .cs-destination small {margin-left:auto;font-size:12px}
    .cs-destination {color:var(--dim)}
    @container(max-width:659px) {
      body .cs-stage .screen-head {gap:8px}
      body .cs-stage .screen-head .screen-title {font-size:17px}
      body .cs-stage .screen-head .screen-sub {flex-basis:0}
      body .cs-stage .screen-head .ph-actions .btn {padding-inline:9px}
    }
    .cs-palette {flex-basis:100%;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center}
    .cs-palette label {display:flex;gap:4px;align-items:center}
    .cs-empty {min-height:54vh;display:grid;place-content:center;justify-items:center;text-align:center;padding:24px;
      background:radial-gradient(color-mix(in srgb,var(--dim) 19%,transparent) 1px, transparent 1px) center / 20px 20px}
    .cs-empty svg {width:112px;color:var(--clay);margin-bottom:20px}
    .cs-empty p {font:15px/1.6 "Hanken Grotesk",system-ui,sans-serif;color:var(--dim);margin:8px auto;max-width:40ch}
`;

export const layoutCss = `
    .cs-layout {display:grid;grid-template-columns:222px minmax(0,var(--cs-view-w,600px)) minmax(310px,1fr);gap:12px;font-size:14px;line-height:1.5}
    .cs-layout article {padding:12px 14px;background:var(--panel);border-left:1px solid var(--line)}
    .cs-layout input,.cs-layout button {display:block;width:100%;color:inherit;background:var(--surface);
      border:1px solid var(--edge);border-radius:8px;padding:7px 10px;font:inherit;box-sizing:border-box}
    .cs-layout button {display:flex;align-items:center;text-align:left;gap:11px;cursor:pointer;margin-top:10px}
    .cs-layout button:hover,.cs-layout button[aria-pressed=true] {border-color:var(--accent);background:var(--clay-tint)}
    .cs-layout img {background:var(--raise);object-fit:contain;border-radius:7px}
    .cs-layout small,.cs-layout strong {display:block}
    .cs-layout small,.cs-layout p {color:var(--dim)}
    .cs-layout strong {font:12px/1.8 var(--mono);color:var(--clay)}
    .cs-layout aside details {margin-top:8px;font-size:12px;color:var(--dim)}
    .cs-layout aside summary {cursor:pointer}
    .cs-layout aside select {width:100%;margin-top:5px;padding:5px;color:var(--ink);background:var(--base);border:1px solid var(--edge);border-radius:6px}
    .cs-layout aside button {padding:7px;gap:8px;line-height:1.35;overflow-wrap:anywhere}
    .cs-layout aside button:hover:not([aria-pressed=true]) {border-color:var(--dim);background:var(--surface)}
    .cs-layout aside button[aria-pressed=true] {box-shadow:inset 3px 0 var(--accent)}
    .cs-layout:has(.cs-unsaved) aside button[aria-pressed=true] > span::after {content:"Editing";display:inline-block;margin-top:2px;
      padding:1px 7px;border-radius:5px;background:var(--accent);color:var(--on-accent);font-size:11px;font-weight:600}
    .cs-layout aside small {font-size:11px}
    .cs-layout aside strong {display:inline-block;font:600 11px "Hanken Grotesk",system-ui,sans-serif;padding:2px 6px;border-radius:5px;margin:3px 0;
      background:color-mix(in srgb,var(--clay) 13%,transparent)}
    .cs-layout aside img {flex:none}
    .cs-layout canvas {position:absolute;inset:0;width:100%;height:100%;cursor:grab}
    .cs-layout figcaption {position:absolute;top:12px;left:12px;right:12px;max-width:fit-content;
      background:#161920e6;color:white;padding:6px 12px;border-radius:9px;font-size:13px}
    .cs-layout figcaption button {color:var(--ink);justify-content:center}
    .cs-layout figure {position:relative;margin:0;background:#c7c4c4;display:grid;place-items:center;min-height:420px}
    .cs-layout figure img {width:100%;height:clamp(420px,57vh,640px);background:none}
    .cs-layout h3 {font:600 11px "Hanken Grotesk",system-ui,sans-serif;letter-spacing:.14em;text-transform:uppercase;margin:24px 0 8px;color:var(--dim)}
    .cs-layout dl {display:grid;grid-template-columns:1fr auto;line-height:2}
    .cs-layout dd {margin:0;text-align:right;font-variant-numeric:tabular-nums}
    .cs-layout article {overflow-wrap:anywhere;min-width:0;max-height:max(360px,var(--cs-room,calc(100vh - 170px)));overflow:auto}
    .cs-outfit div {display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px}
    .cs-outfit button {margin:0;padding:7px;font-size:13px}
    .cs-outfit > button {margin:8px 0;width:100%;justify-content:center}
    .cs-outfit > button:disabled {opacity:.55;cursor:default}
    .cs-outfit small {display:block}
    .cs-outfit section {border-top:1px solid var(--edge);margin-top:14px;padding-top:10px}
    .cs-outfit section button {margin-top:6px;width:100%;justify-content:center}
    .cs-outfit section button:disabled {opacity:.5;cursor:default}
    .cs-animation {font-variant-numeric:tabular-nums}
    .cs-animation label:has(input[type=number]) {display:flex;align-items:center;justify-content:space-between}
    .cs-animation input[type=checkbox] {display:inline-block;width:auto;vertical-align:middle}
    .cs-sheet {width:min(94vw,99vh,1080px);padding:16px;border:1px solid var(--edge);border-radius:16px;
      background:var(--base);color:var(--ink);box-sizing:border-box;margin:auto}
    .cs-sheet::backdrop {background:#15181dcc}
    .cs-sheet header {display:flex;align-items:center;gap:10px;margin-bottom:10px}
    .cs-sheet header b {margin-right:auto}
    .cs-sheet header button {width:auto;padding:6px 12px}
    .cs-sheet .cs-tiles {display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
    .cs-sheet canvas {position:static;display:block;cursor:default;height:auto;border-radius:8px;margin-bottom:4px}
    .cs-sheet .cs-tiles div {font-size:12px;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
    @media(max-width:660px){.cs-sheet .cs-tiles {grid-template-columns:repeat(2,minmax(0,1fr))}}
    .cs-animation h3 {margin-top:14px}
    .cs-animation legend {padding:0}
    .cs-animation dl {font-size:13px;margin:8px 0}
    .cs-strand {margin:10px 0;border-block:1px solid var(--edge);padding:6px 0}
    .cs-strand [hidden] {display:none!important}
    .cs-strand fieldset {border:none;padding:0;margin:0;min-width:0}
    .cs-strand label,.cs-strand small {display:block;margin:6px 0;font-size:13px}
    .cs-strand select,.cs-strand button {width:100%;justify-content:center;margin:3px 0;padding:6px;
      color:inherit;background:var(--base);border:1px solid var(--edge);border-radius:7px}
    .cs-strand button:last-child {background:var(--clay);color:var(--base)}
    .cs-strand button:disabled {opacity:.6}
    .cs-strand input[type=number] {width:33%;padding:5px;font-size:12px}
    .cs-rig summary {cursor:pointer;color:var(--clay);padding:4px 0}
    .cs-rig dl {font-size:13px;margin:8px 0}
    .cs-rig button,.cs-layout article > div > button {justify-content:center}
    .cs-rig .cs-report,.cs-layout article > div > button + h2 {margin-top:16px}
    .cs-pose {margin:10px 0}
    .cs-pose small {display:block;margin:6px 0}
    .cs-pose label {display:grid;grid-template-columns:14px 1fr 54px;gap:6px;align-items:center;font-size:13px}
    .cs-pose output {text-align:right;font-variant-numeric:tabular-nums}
    .cs-pose input {width:100%;accent-color:var(--clay)}
    .cs-map label {display:flex;align-items:center;gap:6px;margin:5px 0;font-size:12px}
    .cs-map select {margin-left:auto;max-width:53%;padding:4px;background:var(--paper);color:var(--ink);border:1px solid var(--edge);border-radius:5px}
    .cs-map small {display:block;margin:6px 0}
    .cs-map button:disabled {opacity:.5}
    .cs-tree {overflow:auto;max-height:300px;font:13px/1.6 var(--mono);white-space:nowrap}
    .cs-tree summary {color:var(--ink);padding:0}
    .cs-tree details,.cs-tree div {padding-left:11px;border-left:1px solid var(--edge)}
    .cs-spring {margin:12px 0;padding:10px;border:1px solid var(--edge);border-radius:10px}
    .cs-spring label {display:block;margin:4px 0;font-size:13px}
    .cs-spring input[type=checkbox] {display:inline;width:auto;vertical-align:middle;accent-color:var(--clay)}
    .cs-spring input[type=range] {width:100%;accent-color:var(--clay)}
    .cs-spring span {float:right}
    .cs-heat h3 {margin-top:0}
    .cs-heat small {display:block;padding-top:11px;background:linear-gradient(90deg,#263344,#2183aa,#34ddc3,#ffda61,#ff5746) top/100% 6px no-repeat;margin-top:10px}
    .cs-heat span {float:right}
    .cs-heat p {font-size:13px;margin:6px 0}
    .cs-heat button {margin-top:0;width:100%;justify-content:center}
    .cs-presets {display:grid;grid-template-columns:1fr 1fr;gap:5px}
    .cs-pose .cs-presets button {margin:0;padding:7px 4px;text-align:center}
    .cs-pose select,.cs-heat select,.cs-export select {width:100%;padding:8px;background:var(--base);color:inherit;border:1px solid var(--edge);border-radius:8px;font:inherit}
    .cs-export p {padding:10px 12px;background:color-mix(in srgb,var(--dim) 10%,transparent);border-radius:8px;margin:8px 0;color:var(--ink);font-size:13px}
    .cs-export p[data-level=warning] {border-left:3px solid var(--clay);color:var(--clay)}
    .cs-parts details {border-top:1px solid var(--edge);padding:10px 0}
    .cs-parts summary {cursor:pointer;font-weight:600;margin-bottom:8px}
    .cs-parts details select,.cs-parts details button {margin:4px 0}
    .cs-parts textarea {border:1px solid var(--edge);border-radius:8px;padding:8px;background:var(--base);color:inherit}
    .cs-parts section {display:grid;grid-template-columns:1fr 1fr;gap:5px;margin:9px 0}
    .cs-parts button {justify-content:center;padding:6px;margin:0;font-size:13px}
    .cs-parts button:disabled {opacity:.48}
    .cs-parts button i {width:11px;height:11px;border-radius:50%;margin-right:5px}
    .cs-parts input {display:inline-block;width:auto;vertical-align:middle;padding:0;accent-color:var(--clay)}
    .cs-parts button[hidden],.cs-parts label[hidden] {display:none}
    .cs-parts label {font-size:13px;display:flex;align-items:center;gap:6px;margin:8px 0}
    .cs-parts small {display:block;margin:6px 0}
    .cs-looks section {margin:12px 0;padding:10px 12px;border:1px solid var(--edge);border-radius:10px}
    .cs-looks h3 {margin-top:0}
    .cs-looks fieldset {border:0;padding:0;margin:0;min-width:0}
    .cs-looks label {display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:10px 0;font-size:13px}
    .cs-looks b {flex:1;min-width:0;overflow-wrap:anywhere;font-weight:500}
    .cs-looks span {font:12px var(--mono);color:var(--dim)}
    .cs-looks input {width:auto;margin:0;padding:0;accent-color:var(--clay)}
    .cs-looks input[type=range] {width:100%}
    .cs-looks input[type=color] {width:44px;height:28px}
    .cs-looks label select {width:auto;max-width:60%;padding:5px}
    .cs-looks button {display:inline-block;width:auto;margin:4px 6px 4px 0;padding:6px 14px}
    .cs-looks button[hidden] {display:none}
    .cs-looks button:disabled {opacity:.5;cursor:default}
    .cs-looks small {display:block;margin:6px 0}
    .cs-look-note {margin:10px 0;padding:8px 12px;border-left:3px solid var(--clay);border-radius:8px;background:var(--surface);font-size:13px;overflow-wrap:anywhere}
    .cs-look-note:empty {display:none}
    .cs-look-note > button {display:block;margin:8px 0 2px}
    .cs-look-note details {margin-top:6px;font-size:12px}
    .cs-face section {display:flex;gap:4px;flex-wrap:wrap}
    .cs-face section button {width:auto;flex:1 0 auto;font-size:12px;padding:6px 4px}
    .cs-face button:disabled {opacity:.5;cursor:default}
    .cs-face button[aria-pressed=true] {background:var(--clay);color:var(--on-accent)}
    .cs-face small {overflow-wrap:anywhere}
    .cs-face button {justify-content:center;padding:6px;margin:7px 0}
    .cs-face details {border-top:1px solid var(--edge);padding:8px 0}
    .cs-face summary {cursor:pointer;font-weight:600}
    .cs-face label {display:block;margin-top:8px;font-size:12px}
    .cs-face span {float:right;color:var(--dim)}
    .cs-face input {padding:0;margin:5px 0;accent-color:var(--clay)}
    .cs-head {position:sticky;top:-12px;z-index:4;background:var(--panel);margin:-12px 0 8px;padding:12px 0 8px}
    .cs-layout article::after {content:"";position:sticky;bottom:-12px;z-index:3;display:block;height:26px;background:linear-gradient(transparent,var(--panel));pointer-events:none}
    .cs-versions {display:flex;margin:0 0 8px;border:1px solid var(--edge);border-radius:8px;overflow:hidden}
    .cs-versions[hidden] {display:none}
    .cs-layout .cs-versions button {flex:1;margin:0;padding:5px 10px;border:0;border-radius:0;justify-content:center;font-size:13px}
    .cs-layout .cs-versions button[aria-pressed=true] {box-shadow:inset 0 -3px var(--accent);font-weight:600}
    .cs-unsaved {margin:0 0 12px;padding:12px 14px;border:2px solid var(--accent);border-radius:10px;color:var(--ink);
      background:color-mix(in srgb,var(--accent) 20%,var(--surface));box-shadow:0 4px 14px rgb(0 0 0/.18)}
    .cs-unsaved b {display:flex;align-items:center;gap:8px;font-size:15px;line-height:1.35}
    .cs-unsaved b::before {content:"!";flex:none;width:20px;height:20px;border-radius:50%;background:var(--accent);color:var(--on-accent);
      font-size:14px;line-height:20px;text-align:center}
    .cs-layout .cs-unsaved p {margin:4px 0 10px;color:var(--ink);font-size:13px}
    .cs-layout .cs-unsaved button {display:inline-block;width:auto;margin:0 6px 0 0;padding:6px 12px;border-color:transparent;background:none}
    .cs-layout .cs-unsaved button:hover {border-color:var(--dim)}
    .cs-layout .cs-unsaved p + button {border-color:var(--accent);background:var(--accent);color:var(--on-accent);font-weight:600}
    .cs-layout .cs-unsaved p + button:hover {border-color:var(--accent-hover);background:var(--accent-hover)}
    .cs-tabs {display:grid;grid-template-columns:repeat(4,auto);gap:4px}
    .cs-tabs button {width:auto;white-space:nowrap;margin:0;padding:6px 3px;justify-content:center;font-weight:600;font-size:12px;background:var(--raise);border-radius:14px}
    .cs-tabs button[aria-pressed=true] {background:var(--accent);color:var(--on-accent)}
    .cs-history {grid-template-columns:220px minmax(0,1fr) clamp(460px,38vw,600px)}
    .cs-chain {display:grid;grid-template-columns:155px minmax(0,1fr);gap:14px;margin-top:14px}
    .cs-chain button {gap:8px;padding:6px;font-size:13px;position:relative;margin:0 0 12px}
    .cs-chain button:not(:last-child)::after {content:"";position:absolute;left:26px;bottom:-13px;width:2px;height:12px;background:var(--edge)}
    .cs-chain button img,.cs-chain button i {width:40px;height:40px;flex:none;object-fit:cover}
    .cs-chain button i {display:grid;place-items:center;background:color-mix(in srgb,var(--dim) 12%,transparent);border-radius:7px;font:15px monospace}
    .cs-chain section {padding:12px;border-radius:10px;border:1px solid var(--edge);max-height:clamp(380px,53vh,580px);overflow:auto;font-size:13px}
    .cs-chain section img {width:100%;height:116px;margin-top:8px}
    .cs-chain h3 {margin:12px 0 4px}
    .cs-chain summary {cursor:pointer;color:var(--clay);padding:5px 0}
    .cs-chain small {font-size:12px;white-space:pre-wrap}
    .cs-chain .cs-warning {padding:8px;border-left:2px solid var(--clay);background:color-mix(in srgb,var(--clay) 9%,transparent)}
    @container(max-width:1099px){.cs-layout.cs-history {grid-template-columns:220px 1fr}.cs-history article {grid-column:1/-1;max-height:none;overflow:visible}.cs-layout.cs-history article::after {display:none}}
    @media(max-width:540px){.cs-chain {display:block}.cs-chain section {max-height:none}}
    .cs-preview {container:cs-preview/inline-size;display:grid;grid-template-rows:auto 1fr auto auto;min-width:0;background:var(--surface);align-self:start}
    .cs-tools,.cs-budget,.cs-budget div {display:flex;align-items:center;flex-wrap:wrap;gap:9px;font:12px "Hanken Grotesk",system-ui,sans-serif}
    .cs-tools,.cs-budget {padding:9px 12px;border-block:1px solid var(--edge)}
    .cs-tools {gap:7px}
    .cs-budget {grid-row:4}
    .cs-tools[hidden],.cs-budget[hidden] {display:none}
    .cs-tools select,.cs-budget select {background:var(--base);color:inherit;border:1px solid var(--edge);padding:5px;border-radius:7px}
    .cs-tools label {display:flex;align-items:center;gap:4px;cursor:pointer}
    .cs-item .cs-oar {display:block;border-left:3px solid var(--clay);padding-left:8px;margin:8px 0 14px}
    .cs-item fieldset input[placeholder] {width:100%;padding:6px;margin-top:6px}
    .cs-item fieldset section {display:flex;gap:5px;flex-wrap:wrap}
    .cs-item fieldset section button {margin:3px 0;font-size:12px;overflow-wrap:anywhere}
    .cs-item fieldset select {padding:4px;background:var(--base);color:inherit;border:1px solid var(--edge);border-radius:6px}
    .cs-item fieldset button {width:auto;display:inline-flex;justify-content:center;padding:6px 12px;margin:8px 0}
    .cs-item fieldset button:disabled {opacity:.55;cursor:default}
    .cs-item summary {cursor:pointer;font-weight:600;padding:7px 0;color:var(--clay)}
    .cs-item fieldset {border:0;padding:0;min-width:0;margin:0 0 8px}
    .cs-item fieldset div {display:grid;grid-template-columns:repeat(3,1fr);gap:5px}
    .cs-item fieldset input[type=number] {min-width:0;width:100%;padding:5px 2px}
    .cs-item fieldset label {font-size:12px;gap:3px}
    .cs-item label {display:flex;align-items:center;gap:7px;cursor:pointer;margin-bottom:5px}
    .cs-item input,.cs-tools input {width:auto;accent-color:var(--clay);margin:0}
    .cs-budget div {gap:6px}
    .cs-budget span {padding:4px 7px;border-radius:6px;background:var(--edge)}
    .cs-budget [data-state="Fits"] {background:#c3e8cd;color:#144627}
    .cs-budget [data-state="Next tier"] {background:#ffe4ad;color:#693e05}
    .cs-budget [data-state="Over"] {background:#ffd1ca;color:#791d1b}
    .cs-budget small {overflow-wrap:anywhere}
    .cs-transport {grid-row:3;display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding:12px;border-top:1px solid var(--edge)}
    .cs-transport[hidden] {display:none}
    .cs-transport button,.cs-transport select {width:auto;margin:0;padding:6px 10px;border:1px solid var(--edge);
      border-radius:8px;background:var(--base);color:inherit;font:inherit;max-width:100%}
    .cs-transport button {justify-content:center;background:var(--surface)}
    .cs-transport select[aria-label="Animation clip"] {flex:1 1 82px;min-width:82px;max-width:220px}
    .cs-transport select[aria-label="Playback speed"] {padding-inline:5px}
    .cs-transport > button {padding-inline:8px}
    .cs-transport > :is(button,select,output) {margin-right:-2px}
    .cs-transport .cs-play {min-width:60px;background:var(--clay);color:var(--base)}
    .cs-transport .cs-play:hover {color:var(--ink)}
    .cs-transport output {font:12px var(--mono);color:var(--dim);white-space:nowrap}
    .cs-transport label {display:flex;align-items:center;gap:6px;margin:0;font-size:12px;color:var(--dim)}
    .cs-transport section input[type=number] {flex:none;width:58px;min-width:0;margin:0;padding:3px 5px;font:12px var(--mono)}
    .cs-transport section > label,.cs-transport section > span {flex:none}
    .cs-transport section > div {display:grid;min-width:0;text-align:right}
    .cs-transport section small {grid-area:1/1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px}
    .cs-transport i {font-style:normal}
    .cs-transport .cs-keys,.cs-transport small:has(+ .cs-keys[data-on]) {visibility:hidden}
    .cs-transport .cs-keys[data-on] {visibility:visible}
    .cs-foot {position:absolute;left:12px;right:20px;bottom:14px;display:grid;gap:6px;pointer-events:none}
    .cs-layout .cs-badge {margin:0;justify-self:start;max-width:100%;padding:3px 9px;border-radius:8px;background:#161920e6;color:white;font-size:12px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:auto}
    .cs-badge[hidden],.cs-look-switch[hidden] {display:none!important}
    .cs-look,.cs-look iframe {position:absolute;inset:0;width:100%;height:100%;border:0}
    .cs-look:not([data-live]) {opacity:0;pointer-events:none}
    .cs-picture {pointer-events:none;background:#cfcdc7}
    .cs-picture img {width:100%;height:100%;object-fit:contain}
    .cs-picture[data-stale] img {opacity:.45}
    .cs-picture[data-stale=view] {display:none}
    .cs-layout .cs-tools > button {display:inline-flex;width:auto;margin:0;padding:4px 10px}
    .cs-tools :is([inert],[aria-disabled=true]) {opacity:.45}
    .cs-layout .cs-tools > button[aria-disabled=true] {transform:translateY(-5px);cursor:default;border-color:var(--edge);background:var(--surface)}
    /* Under its button and without a width: a toolbar that wraps moves the camera, and a picture is then out of date. */
    .cs-tools small {flex:none;width:0;margin-left:-7px;white-space:nowrap;direction:rtl;font-size:10px;line-height:1;transform:translateY(15px)}
    .cs-tools small[hidden],.cs-foot:has(.cs-views[hidden]) .cs-look-switch {display:none}
    .cs-look-row {display:flex;align-items:center;gap:6px}
    .cs-views {display:flex;flex-wrap:wrap;gap:6px;pointer-events:none}
    .cs-views[hidden] {display:none}
    .cs-views span,.cs-look-switch {display:flex;pointer-events:auto;border:1px solid var(--edge);border-radius:8px;overflow:hidden;background:var(--base)}
    .cs-layout .cs-foot button {width:auto;margin:0;padding:5px 9px;border:0;border-radius:0;background:none;font-size:12px;line-height:18px}
    .cs-layout .cs-foot button + button {border-left:1px solid var(--edge)}
    .cs-layout .cs-foot button:hover,.cs-layout .cs-foot button[aria-pressed=true] {background:var(--clay-tint)}
    .cs-layout .cs-foot button[aria-pressed=true] {box-shadow:inset 0 -3px var(--accent)}
    .cs-clips {position:relative;max-height:292px;overflow:auto;border:1px solid var(--edge);border-radius:8px;
      background:linear-gradient(var(--panel) 40%,transparent) top/100% 30px local no-repeat,linear-gradient(transparent,var(--panel) 60%) bottom/100% 30px local no-repeat,
        linear-gradient(color-mix(in srgb,var(--ink) 26%,transparent),transparent) top/100% 5px no-repeat,linear-gradient(transparent,color-mix(in srgb,var(--ink) 26%,transparent)) bottom/100% 5px no-repeat}
    .cs-layout .cs-clips button {margin:0;padding:8px 10px;border:0;border-left:4px solid transparent;border-radius:0;background:none;color:var(--ink);font-size:13px;line-height:20px}
    .cs-layout .cs-clips button[aria-pressed=true] {border-left-color:var(--accent);background:var(--clay-tint)}
    .cs-clips button:hover:enabled:not([aria-pressed=true]) {background:var(--surface)}
    .cs-clips button:disabled {opacity:.5;cursor:default}
    .cs-clips b {flex:1;min-width:0;overflow-wrap:anywhere;font-weight:500}
    .cs-clips em {font-style:normal;font-size:11px;color:var(--clay)}
    .cs-clips span {font:11px var(--mono);color:var(--dim)}
    .cs-layout canvas:focus-visible {outline:3px solid var(--accent);outline-offset:-3px}
    .cs-transport :disabled {opacity:.5;cursor:default}
    .cs-transport input {padding:0;accent-color:var(--clay);cursor:pointer;flex:1;min-width:80px}
    .cs-transport span {font:12px var(--mono)}
    .cs-transport section {display:flex;gap:10px;align-items:center;width:100%}
    .cs-transport small {margin-left:auto}
${narrowCss}`;
