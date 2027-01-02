// The page in a narrow window or beside an open chat. These rules come after the others in styles.js.
export const narrowCss = `
    @container(max-width:899px) {
      .cs-layout {grid-template-columns:minmax(0,var(--cs-view-w,1fr)) minmax(310px,1fr)}
      .cs-layout.cs-history {grid-template-columns:minmax(0,1fr)}
      .cs-layout aside {grid-column:1/-1;display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;min-width:0}
      .cs-layout aside > input {width:190px;flex:none}
      .cs-layout aside details {margin:0;flex:none}
      .cs-layout aside details[open] {order:1;flex-basis:100%}
      .cs-layout aside details[open] select {width:auto;max-width:100%;margin-right:6px}
      .cs-layout aside > div {display:flex;gap:8px;flex:1;min-width:0;overflow-x:auto;scrollbar-width:thin;padding:2px}
      .cs-layout aside > p {margin:0;font-size:12px}
      .cs-layout aside > p:empty {display:none}
      .cs-layout aside button {margin:0;padding:5px 9px;width:auto;flex:none;max-width:200px}
      .cs-layout aside button img {width:32px;height:32px}
      .cs-layout aside button span {display:flex;align-items:center;gap:4px;min-width:0}
      .cs-layout aside button span > b:first-child {overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .cs-layout aside button :is(small,strong):not(.cs-attention) {display:none}
      .cs-layout aside .cs-attention {white-space:nowrap;color:var(--clay)}
    }
    @container cs-preview (max-width:619px) {.cs-transport i {display:none}}
    @container cs-preview (max-width:499px) {
      .cs-transport section {flex-wrap:wrap;gap:6px 10px}
      .cs-transport section > input {flex-basis:100%}
      .cs-transport section > div {margin-left:auto}
      .cs-transport i {display:inline}
    }
    @container cs-preview (max-width:429px) {
      .cs-transport {gap:8px 6px}
      .cs-transport > output {display:none}
      .cs-transport > button {padding-inline:6px}
      .cs-transport > :is(button,select,output) {margin-right:0}
      .cs-transport select[aria-label="Playback speed"] {padding-inline:2px}
      .cs-layout .cs-foot button {padding-inline:7px}
    }
    @container(max-width:429px) {body .cs-stage .screen-head .screen-sub {display:none}}
    @container(max-width:659px) {
      .cs-layout aside > input {flex:1;width:0}
      .cs-layout aside > div {flex-wrap:wrap;flex-basis:100%;max-height:84px;overflow:hidden auto}
      .cs-layout,.cs-layout.cs-history {display:block;grid-template-columns:none}
      .cs-layout aside {margin-bottom:12px}
      .cs-layout article {max-height:none;overflow:visible}
      .cs-layout article::after {display:none}
    }
`;
