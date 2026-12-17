// "Desktop sync" settings section, styled after the chosen card-fluid design.
// The page stays a click-only checkbox list: no package names to type, no
// YAML/JSON, and compatibility exclusions are a quiet read-only foldout.

const DESKTOP_SYNC_CSS = "\n@property --ds-tone{syntax:\"<color>\";inherits:true;initial-value:#67d8b4}\n@property --ds-tone-soft{syntax:\"<color>\";inherits:true;initial-value:rgba(103,216,180,.105)}\n@property --ds-tone-ring{syntax:\"<color>\";inherits:true;initial-value:rgba(103,216,180,.21)}\n\n.desktop-sync-page{\n  --ds-bg:#090b10;\n  --ds-text:#eef1f8;\n  --ds-text-2:#9aa7be;\n  --ds-muted:#77849b;\n  --ds-faint:#657188;\n  --ds-accent:#8b9cff;\n  --ds-mint:#67d8b4;\n  --ds-amber:#e4b56d;\n  --ds-line:rgba(158,174,216,.115);\n  --ds-line-soft:rgba(158,174,216,.075);\n  --ds-ease:cubic-bezier(.2,.8,.2,1);\n  --ds-spring:cubic-bezier(.34,1.56,.64,1);\n  --ds-sans:-apple-system,BlinkMacSystemFont,\"SF Pro Text\",\"PingFang SC\",\"Hiragino Sans GB\",\"Segoe UI\",\"Microsoft YaHei\",sans-serif;\n  --ds-mono:ui-monospace,\"SF Mono\",SFMono-Regular,Menlo,Consolas,\"Liberation Mono\",monospace;\n}\n.desktop-sync-page *, .desktop-sync-page *::before, .desktop-sync-page *::after{box-sizing:border-box}\n\n.desktop-sync-page{\n  margin:0;min-height:100vh;overflow-x:hidden;position:relative;\n  font-family:var(--ds-sans);color:var(--ds-text);\n  background:\n    radial-gradient(900px 480px at 50% -160px,rgba(105,130,246,.15),transparent 72%),\n    radial-gradient(680px 420px at 104% 20%,rgba(89,182,178,.055),transparent 72%),\n    var(--ds-bg);\n  -webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;\n}\n.desktop-sync-page::before{\n  content:\"\";position:fixed;inset:0;pointer-events:none;z-index:0;\n  background-image:radial-gradient(rgba(166,182,228,.16) .6px,transparent .8px);\n  background-size:22px 22px;opacity:.55;\n  -webkit-mask-image:radial-gradient(ellipse 68% 44% at 50% 0%,#000 12%,transparent 78%);\n  mask-image:radial-gradient(ellipse 68% 44% at 50% 0%,#000 12%,transparent 78%);\n}\n.desktop-sync-page ::selection{background:rgba(130,147,255,.34);color:#fff}\n.desktop-sync-page button, .desktop-sync-page input{font:inherit}\n.desktop-sync-page button{-webkit-tap-highlight-color:transparent}\n.desktop-sync-page code{font-family:var(--ds-mono)}\n.desktop-sync-page .sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}\n\n.desktop-sync-page .shell{position:relative;z-index:1;width:100%;max-width:860px;margin:0 auto;padding:38px 24px 64px}\n\n/* ── Header ── */\n.desktop-sync-page .page-head{margin-bottom:26px}\n.desktop-sync-page .eyebrow{display:inline-flex;align-items:center;gap:8px;font-size:11.5px;font-weight:560;line-height:1.2;letter-spacing:.13em;color:#8d9ab7}\n.desktop-sync-page .eyebrow-mark{display:inline-flex;align-items:center;justify-content:center;width:19px;height:19px;color:#98a8ff}\n.desktop-sync-page .eyebrow-mark svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round}\n.desktop-sync-page .eyebrow .sep{color:#4e5a72;letter-spacing:0;margin:0 -2px}\n.desktop-sync-page h1{\n  margin:11px 0 0;width:fit-content;font-size:clamp(31px,4vw,39px);line-height:1.2;font-weight:650;letter-spacing:-.03em;\n  background:linear-gradient(180deg,#ffffff 12%,#c3cbe0 100%);-webkit-background-clip:text;background-clip:text;color:transparent;\n}\n.desktop-sync-page .head-bottom{display:flex;flex-wrap:wrap;align-items:flex-end;gap:12px 20px;margin-top:11px}\n.desktop-sync-page .lede{margin:0;flex:1 1 520px;max-width:640px;font-size:14px;line-height:1.78;color:#96a3ba;letter-spacing:.005em}\n.desktop-sync-page .lede strong{font-weight:600;color:#c2cce1}\n.desktop-sync-page .flow-chip{\n  flex:none;display:inline-flex;align-items:center;gap:9px;height:30px;padding:0 12px;margin-bottom:3px;\n  border-radius:999px;border:1px solid rgba(158,174,216,.125);background:rgba(122,140,196,.06);\n  font-size:11px;font-weight:530;letter-spacing:.02em;color:#7f8da8;white-space:nowrap;\n}\n.desktop-sync-page .flow-chip b{font-weight:570;color:#b8c3da}\n.desktop-sync-page .flow-track{position:relative;width:36px;height:1px;background:rgba(144,161,204,.24)}\n.desktop-sync-page .flow-track::after{content:\"\";position:absolute;right:-1px;top:-2.5px;width:5px;height:5px;border-top:1px solid rgba(150,166,208,.55);border-right:1px solid rgba(150,166,208,.55);transform:rotate(45deg)}\n.desktop-sync-page .flow-track i{position:absolute;top:-1.5px;left:0;width:4px;height:4px;border-radius:50%;background:#95a6ff;box-shadow:0 0 7px rgba(124,146,255,.85);animation:flowDot 2.8s cubic-bezier(.55,0,.45,1) infinite}\n\n/* ── Whitelist panel ── */\n.desktop-sync-page .panel{\n  position:relative;isolation:isolate;border-radius:24px;padding:24px 24px 20px;\n  border:1px solid var(--ds-line);\n  background:linear-gradient(180deg,rgba(22,27,39,.91) 0%,rgba(15,19,28,.94) 100%);\n  box-shadow:inset 0 1px 0 rgba(255,255,255,.045),0 28px 60px -36px rgba(0,0,0,.72);\n  -webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);\n}\n.desktop-sync-page .panel::before{content:\"\";position:absolute;top:0;left:28px;right:28px;height:1px;background:linear-gradient(90deg,transparent,rgba(157,176,255,.38),transparent);pointer-events:none}\n.desktop-sync-page .title-row{display:flex;align-items:center;justify-content:space-between;gap:12px}\n.desktop-sync-page .title-row h2{margin:0;font-size:17px;font-weight:630;line-height:1.5;letter-spacing:-.005em;color:#edf0f7}\n.desktop-sync-page .excluded-badge{\n  flex:none;display:inline-flex;align-items:center;gap:5px;height:27px;padding:0 10px 0 9px;border-radius:999px;\n  border:1px solid rgba(138,155,255,.17);background:rgba(124,144,255,.075);color:#aab8ff;\n  font-size:11.5px;font-weight:540;letter-spacing:.015em;white-space:nowrap;\n}\n.desktop-sync-page .excluded-badge .dot{width:5px;height:5px;border-radius:50%;background:#8c9eff;box-shadow:0 0 0 3px rgba(140,158,255,.13)}\n.desktop-sync-page .count-num{font-weight:650;font-variant-numeric:tabular-nums;display:inline-block}\n.desktop-sync-page .count-num.bump{animation:countBump .36s var(--ds-spring)}\n.desktop-sync-page .section-desc{margin:7px 0 0;font-size:12.5px;line-height:1.72;color:#8491a8;letter-spacing:.005em}\n\n.desktop-sync-page .locked-group{margin-top:17px;padding:3px;border-radius:16px;border:1px solid rgba(150,167,208,.078);background:rgba(7,10,16,.44);box-shadow:inset 0 1px 0 rgba(255,255,255,.018)}\n.desktop-sync-page .locked-group .row-wrap + .row-wrap{border-top:1px solid rgba(152,168,208,.06)}\n.desktop-sync-page .locked-group .row-wrap{margin-bottom:0}\n.desktop-sync-page .plugin-row{\n  position:relative;isolation:isolate;display:grid;grid-template-columns:22px minmax(0,1fr) auto;grid-template-areas:\"check names side\";\n  align-items:center;column-gap:13px;min-height:60px;padding:10px 12px;border-radius:13px;\n  cursor:pointer;user-select:none;-webkit-user-select:none;\n  transition:background-color .24s ease;\n}\n.desktop-sync-page .plugin-row::before{\n  content:\"\";position:absolute;left:0;top:15px;bottom:15px;width:2px;border-radius:2px;z-index:-1;\n  background:linear-gradient(180deg,#a4b2ff,#7489ff);opacity:0;transform:scaleY(.35);\n  transition:opacity .26s ease,transform .34s var(--ds-ease);\n}\n.desktop-sync-page label.plugin-row:hover{background:rgba(140,157,208,.06)}\n.desktop-sync-page label.plugin-row:active{background:rgba(140,157,208,.095)}\n.desktop-sync-page .plugin-row.is-excluded{background:rgba(125,144,255,.055)}\n.desktop-sync-page .plugin-row.is-excluded::before{opacity:.75;transform:scaleY(1)}\n.desktop-sync-page .plugin-row.locked{min-height:54px;padding:9px 10px;cursor:default}\n.desktop-sync-page .plugin-row.locked::before{display:none}\n.desktop-sync-page .plugin-row.locked:hover{background:rgba(140,157,188,.022)}\n\n.desktop-sync-page .plugin-row input[type=\"checkbox\"]{position:absolute;width:20px;height:20px;margin:0;opacity:0;pointer-events:none}\n.desktop-sync-page .check-hit{grid-area:check;display:inline-flex;align-items:center;justify-content:center;position:relative;width:20px;height:20px;cursor:inherit}\n.desktop-sync-page .check{\n  grid-area:check;position:relative;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;flex:none;\n  border-radius:7px;border:1.5px solid #3a465d;background:rgba(255,255,255,.025);\n  box-shadow:inset 0 1px 0 rgba(255,255,255,.045);\n  transition:border-color .24s ease,background-color .28s ease,box-shadow .32s ease,transform .24s var(--ds-spring);\n}\n.desktop-sync-page .check::before{\n  content:\"\";position:absolute;inset:0;border-radius:7px;opacity:0;transform:scale(.28);\n  background:linear-gradient(140deg,#a8b5ff 0%,#758bff 52%,#657bf0 100%);\n  transition:transform .38s var(--ds-spring),opacity .2s ease,border-radius .42s var(--ds-spring);\n}\n.desktop-sync-page .check svg{position:relative;z-index:1;width:14px;height:14px;overflow:visible}\n.desktop-sync-page .check path{fill:none;stroke:#0b1021;stroke-width:2.1;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:17;stroke-dashoffset:17;transition:stroke-dashoffset .3s cubic-bezier(.65,0,.35,1) .04s}\n.desktop-sync-page label.plugin-row:hover input:not(:checked):not(:disabled) + .check{border-color:#6477ae;background:rgba(128,146,255,.07)}\n.desktop-sync-page label.plugin-row:hover input:checked + .check{box-shadow:0 5px 15px -3px rgba(116,138,255,.55)}\n.desktop-sync-page input:active:not(:disabled) + .check{transform:scale(.86)}\n.desktop-sync-page input:checked + .check{border-color:transparent;box-shadow:0 4px 13px -3px rgba(116,138,255,.46)}\n.desktop-sync-page input:checked + .check::before{opacity:1;transform:scale(1);border-radius:30%}\n.desktop-sync-page input:checked + .check path{stroke-dashoffset:0}\n.desktop-sync-page input:focus-visible + .check{outline:2.5px solid #a9b6ff;outline-offset:3px}\n.desktop-sync-page input:checked:disabled + .check{border-color:rgba(157,170,202,.24);background:rgba(140,154,184,.14);box-shadow:none}\n.desktop-sync-page input:checked:disabled + .check::before{opacity:1;transform:scale(1);border-radius:30%;background:linear-gradient(140deg,#8d9bb8,#72809d)}\n.desktop-sync-page input:checked:disabled + .check path{stroke:#101520;stroke-dashoffset:0;transition:none}\n.desktop-sync-page .check-hit:focus-within .check{outline:2.5px solid #a9b6ff;outline-offset:3px}\n\n.desktop-sync-page .names{grid-area:names;min-width:0;display:flex;flex-direction:column;align-items:flex-start;justify-content:center}\n.desktop-sync-page .plugin-name{display:block;max-width:100%;font-size:14px;line-height:1.4;font-weight:560;letter-spacing:.004em;color:#e7ebf4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.desktop-sync-page .pkg{display:block;max-width:100%;margin-top:3px;font-size:11.5px;line-height:1.45;letter-spacing:.012em;color:#75839b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.desktop-sync-page .locked .plugin-name{color:#c3cbdc;font-weight:520}\n.desktop-sync-page .locked .pkg{color:#69758b}\n.desktop-sync-page .side{grid-area:side;display:inline-flex;align-items:center;justify-content:flex-end;gap:9px;min-width:0}\n.desktop-sync-page .tag{\n  flex:none;display:inline-flex;align-items:center;gap:4px;height:23px;padding:0 8px;border-radius:7px;\n  border:1px solid transparent;font-size:11px;line-height:1;font-weight:520;letter-spacing:.012em;white-space:nowrap;\n  transition:background-color .3s ease,border-color .3s ease,color .3s ease;\n}\n.desktop-sync-page .tag svg{width:10px;height:10px;flex:none}\n.desktop-sync-page .tag-auto{color:#8e9eba;background:rgba(128,146,180,.07);border-color:rgba(128,146,180,.105)}\n.desktop-sync-page .tag-preset{color:#dcc79e;background:rgba(212,181,124,.08);border-color:rgba(212,181,124,.145)}\n.desktop-sync-page .tag-warn{color:#e2b878;background:rgba(226,184,120,.07);border-color:rgba(226,184,120,.135)}\n.desktop-sync-page .tag-lock{height:21px;color:#9ca8bc;background:rgba(145,158,185,.085);border-color:rgba(145,158,185,.12);font-size:10.5px;padding:0 7px}\n.desktop-sync-page .tag-scope{height:21px;font-size:10.5px;padding:0 7px}\n.desktop-sync-page .tag-web{color:#9eadde;background:rgba(126,146,240,.07);border-color:rgba(126,146,240,.115)}\n.desktop-sync-page .tag-desk{color:#b8addb;background:rgba(160,146,220,.065);border-color:rgba(160,146,220,.11)}\n\n.desktop-sync-page .save-state{\n  flex:none;display:inline-flex;align-items:center;justify-content:flex-end;gap:5px;width:0;opacity:0;overflow:hidden;\n  white-space:nowrap;font-size:11px;line-height:1;color:#8795ad;\n  transition:width .24s var(--ds-ease),opacity .18s ease,color .2s ease;\n}\n.desktop-sync-page .row-wrap .is-saving .save-state, .desktop-sync-page .row-wrap .is-saved .save-state{width:54px;opacity:1}\n.desktop-sync-page .save-spinner, .desktop-sync-page .save-check{display:none;flex:none}\n.desktop-sync-page .save-spinner{width:11px;height:11px;border-radius:50%;border:1.5px solid rgba(160,175,204,.24);border-top-color:#9eafff;animation:spin .68s linear infinite}\n.desktop-sync-page .save-check{width:12px;height:12px;color:#7fe0c3}\n.desktop-sync-page .save-check path{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:16;stroke-dashoffset:16}\n.desktop-sync-page .is-saving .save-spinner{display:block}\n.desktop-sync-page .is-saved .save-check{display:block}\n.desktop-sync-page .is-saved .save-check path{animation:draw .3s ease .02s forwards}\n.desktop-sync-page .is-saved .save-state{color:#87dcc5}\n\n.desktop-sync-page .search-box{\n  display:flex;align-items:center;gap:10px;height:44px;margin-top:16px;padding:0 10px 0 13px;border-radius:13px;\n  border:1px solid rgba(155,171,213,.12);background:rgba(8,11,18,.52);\n  transition:border-color .26s ease,box-shadow .26s ease,background-color .26s ease;\n}\n.desktop-sync-page .search-box:hover{border-color:rgba(155,171,213,.19)}\n.desktop-sync-page .search-box:focus-within{border-color:rgba(134,153,255,.58);background:rgba(10,14,23,.8);box-shadow:0 0 0 3px rgba(126,146,255,.12)}\n.desktop-sync-page .search-icon{flex:none;width:17px;height:17px;color:#75839c;transition:color .25s ease}\n.desktop-sync-page .search-box:focus-within .search-icon{color:#a8b5ff}\n.desktop-sync-page #dsPluginSearch{flex:1;min-width:0;height:100%;padding:0;border:0;outline:0;background:transparent;color:#e9edf7;font-size:13.5px;letter-spacing:.005em;caret-color:#96a7ff}\n.desktop-sync-page #dsPluginSearch::placeholder{color:#657189;opacity:1}\n.desktop-sync-page .search-hint{flex:none;font-size:11px;line-height:1;font-family:var(--ds-mono);color:#70809a;padding:4px 6px;border-radius:6px;border:1px solid rgba(158,175,215,.12);background:rgba(255,255,255,.018);white-space:nowrap;transition:color .25s ease}\n.desktop-sync-page .search-wrap.has-query .search-hint{color:#98a6c1;border-color:transparent;background:transparent;font-family:var(--ds-sans);padding:4px 2px}\n.desktop-sync-page .clear-search{\n  display:none;flex:none;align-items:center;justify-content:center;width:25px;height:25px;padding:0;border:0;border-radius:8px;\n  background:rgba(255,255,255,.055);color:#9ba8c0;cursor:pointer;transition:background-color .2s ease,color .2s ease,transform .2s var(--ds-ease);\n}\n.desktop-sync-page .search-wrap.has-query .clear-search{display:inline-flex}\n.desktop-sync-page .clear-search:hover{background:rgba(255,255,255,.105);color:#e8ecf7}\n.desktop-sync-page .clear-search:active{transform:scale(.9)}\n.desktop-sync-page .clear-search svg{width:12px;height:12px}\n.desktop-sync-page .search-box button:focus-visible, .desktop-sync-page .empty-clear:focus-visible{outline:2px solid #9eaeff;outline-offset:2px}\n\n.desktop-sync-page .list-shell{position:relative;margin-top:9px}\n.desktop-sync-page .list-shell::after{content:\"\";position:absolute;left:0;right:8px;bottom:0;height:36px;border-radius:0 0 12px 12px;pointer-events:none;background:linear-gradient(180deg,rgba(15,19,28,0),rgba(15,19,28,.9) 68%,#0f131c);opacity:1;transition:opacity .28s ease}\n.desktop-sync-page .list-shell.at-end::after, .desktop-sync-page .list-shell.is-empty::after{opacity:0}\n.desktop-sync-page .plugin-list{max-height:324px;overflow-y:auto;overscroll-behavior:contain;padding:2px 3px 10px 0;scrollbar-width:thin;scrollbar-color:rgba(148,163,198,.26) transparent}\n.desktop-sync-page .plugin-list::-webkit-scrollbar{width:6px}\n.desktop-sync-page .plugin-list::-webkit-scrollbar-track{background:transparent}\n.desktop-sync-page .plugin-list::-webkit-scrollbar-thumb{background:rgba(148,163,198,.22);border-radius:99px}\n.desktop-sync-page .plugin-list:hover::-webkit-scrollbar-thumb{background:rgba(148,163,198,.34)}\n.desktop-sync-page .row-wrap{display:grid;grid-template-rows:1fr;margin-bottom:2px;opacity:1;transition:grid-template-rows .32s var(--ds-ease),opacity .22s ease,margin-bottom .32s var(--ds-ease)}\n.desktop-sync-page .row-wrap.is-filtered{grid-template-rows:0fr;opacity:0;margin-bottom:0;pointer-events:none}\n.desktop-sync-page .row-clip{min-height:0;overflow:hidden}\n\n.desktop-sync-page .empty-state{display:grid;grid-template-rows:0fr;opacity:0;transition:grid-template-rows .36s var(--ds-ease),opacity .26s ease}\n.desktop-sync-page .empty-state.show{grid-template-rows:1fr;opacity:1}\n.desktop-sync-page .empty-inner{min-height:0;overflow:hidden}\n.desktop-sync-page .empty-content{padding:25px 16px 30px;text-align:center}\n.desktop-sync-page .empty-icon{display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:13px;color:#8798c8;background:rgba(130,148,220,.08);border:1px solid rgba(140,158,225,.1)}\n.desktop-sync-page .empty-icon svg{width:18px;height:18px}\n.desktop-sync-page .empty-title{margin:12px 0 0;font-size:13.5px;font-weight:560;color:#cbd3e4}\n.desktop-sync-page .empty-desc{margin:6px 0 0;font-size:12px;line-height:1.65;color:#748199}\n.desktop-sync-page .empty-clear{margin-top:14px;height:32px;padding:0 14px;border-radius:9px;border:1px solid rgba(150,168,220,.17);background:rgba(132,150,220,.08);color:#bdc9f4;font-size:12px;font-weight:550;cursor:pointer;transition:background-color .22s ease,border-color .22s ease,transform .2s var(--ds-ease)}\n.desktop-sync-page .empty-clear:hover{background:rgba(132,150,220,.14);border-color:rgba(150,168,220,.28)}\n.desktop-sync-page .empty-clear:active{transform:scale(.97)}\n\n/* ── Remote status cards ── */\n.desktop-sync-page .remote-section{margin-top:28px}\n.desktop-sync-page .remote-heading{display:flex;align-items:center;gap:12px;margin-bottom:14px}\n.desktop-sync-page .remote-heading h2{margin:0;font-size:15px;font-weight:610;letter-spacing:.01em;color:#e4e9f3}\n.desktop-sync-page .remote-heading span{margin-left:auto;font-size:11.5px;letter-spacing:.03em;color:#6c7991}\n.desktop-sync-page .remote-heading::after{display:none}\n.desktop-sync-page .remote-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:stretch}\n\n.desktop-sync-page .remote-card{\n  --ds-tone:#67d8b4;--ds-tone-soft:rgba(103,216,180,.105);--ds-tone-ring:rgba(103,216,180,.21);\n  position:relative;isolation:isolate;display:flex;flex-direction:column;overflow:hidden;\n  padding:22px 22px 16px;border-radius:20px;border:1px solid rgba(156,173,217,.13);\n  background:radial-gradient(130% 100% at 100% 0%,var(--ds-tone-soft),transparent 58%),linear-gradient(180deg,rgba(28,34,48,.88) 0%,rgba(17,21,31,.93) 100%);\n  box-shadow:inset 0 1px 0 rgba(255,255,255,.055),0 18px 42px -26px rgba(0,0,0,.72);\n  transition:--ds-tone .55s ease,--ds-tone-soft .55s ease,--ds-tone-ring .55s ease,transform .4s var(--ds-ease),border-color .3s ease,box-shadow .35s ease;\n  will-change:transform;\n}\n.desktop-sync-page .remote-card[data-state=\"pending\"]{--ds-tone:#e4b56d;--ds-tone-soft:rgba(228,181,109,.10);--ds-tone-ring:rgba(228,181,109,.21)}\n.desktop-sync-page .remote-card::after{content:\"\";position:absolute;top:0;left:26px;right:26px;height:1px;background:linear-gradient(90deg,transparent,var(--ds-tone-ring),transparent);pointer-events:none}\n@media (hover:hover){.desktop-sync-page .remote-card:hover{transform:translateY(-3px);border-color:rgba(170,188,232,.235);box-shadow:inset 0 1px 0 rgba(255,255,255,.075),0 26px 46px -24px rgba(0,0,0,.82)}}\n.desktop-sync-page .remote-card.is-syncing{border-color:var(--ds-tone-ring)}\n.desktop-sync-page .card-head{display:flex;align-items:center;justify-content:space-between;gap:10px}\n.desktop-sync-page .remote-id{display:flex;align-items:center;gap:11px;min-width:0}\n.desktop-sync-page .remote-glyph{flex:none;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:11px;color:#a6b6ee;background:rgba(132,151,255,.075);border:1px solid rgba(150,168,235,.105);box-shadow:inset 0 1px 0 rgba(255,255,255,.05)}\n.desktop-sync-page .remote-glyph svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}\n.desktop-sync-page .remote-id h3{margin:0;font-size:14px;font-weight:620;line-height:1.3;letter-spacing:.005em;color:#eef1f8;white-space:nowrap}\n.desktop-sync-page .last-sync{margin-top:4px;font-size:11.5px;line-height:1.45;color:#7e8ba2;letter-spacing:.01em;white-space:nowrap}\n.desktop-sync-page .last-sync time{display:inline-block;color:#a4b0c7;font-variant-numeric:tabular-nums}\n.desktop-sync-page .last-sync.time-refresh time{animation:timeIn .5s var(--ds-ease)}\n\n.desktop-sync-page .status-pill{\n  flex:none;display:grid;grid-template-columns:auto auto;align-items:center;column-gap:6px;height:27px;min-width:80px;padding:0 10px 0 9px;border-radius:999px;\n  background:var(--ds-tone-soft);border:1px solid var(--ds-tone-ring);color:var(--ds-tone);\n  font-size:11.5px;line-height:1;font-weight:600;letter-spacing:.025em;\n  transition:background-color .5s ease,border-color .5s ease,color .5s ease,box-shadow .4s ease;\n}\n.desktop-sync-page .pill-dot{grid-column:1;width:6px;height:6px;border-radius:50%;background:var(--ds-tone);box-shadow:0 0 0 3px var(--ds-tone-soft);transition:background-color .5s ease,box-shadow .5s ease}\n.desktop-sync-page .pill-copy{grid-column:2;display:grid;align-items:center}\n.desktop-sync-page .pill-word{grid-area:1/1;display:block;white-space:nowrap;transition:opacity .34s ease,transform .42s var(--ds-ease)}\n.desktop-sync-page .pill-word.synced{opacity:0;transform:translateY(8px)}\n.desktop-sync-page .pill-word.pending{opacity:1;transform:none}\n.desktop-sync-page .remote-card[data-state=\"synced\"] .pill-word.synced{opacity:1;transform:none}\n.desktop-sync-page .remote-card[data-state=\"synced\"] .pill-word.pending{opacity:0;transform:translateY(-8px)}\n.desktop-sync-page .remote-card[data-state=\"pending\"] .pill-dot{animation:dotPulse 2.5s ease-in-out infinite}\n.desktop-sync-page .remote-card.is-syncing .pill-dot{animation:dotBreathe .9s ease-in-out infinite}\n.desktop-sync-page .remote-card.just-synced .status-pill{animation:pillSettle .8s var(--ds-ease)}\n.desktop-sync-page .remote-card.just-synced .remote-glyph svg{animation:glyphNod .72s var(--ds-ease)}\n\n.desktop-sync-page .card-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:18px}\n.desktop-sync-page .metrics{display:flex;align-items:stretch;min-width:0}\n.desktop-sync-page .metric{display:inline-flex;flex-direction:column-reverse;align-items:flex-start;min-width:44px;padding-right:14px}\n.desktop-sync-page .metric + .metric{padding-left:14px;border-left:1px solid rgba(160,176,216,.105)}\n.desktop-sync-page .metric-value{display:inline-block;font-size:22px;line-height:1.05;font-weight:600;letter-spacing:-.02em;color:#eef2fb;font-variant-numeric:tabular-nums}\n.desktop-sync-page .metric-label{display:block;margin-top:5px;font-size:11px;line-height:1.2;letter-spacing:.045em;color:#7a879e}\n.desktop-sync-page .metric-value.pop{animation:valuePop .46s var(--ds-spring)}\n.desktop-sync-page .retry{\n  flex:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:108px;height:36px;padding:0 13px;border-radius:11px;\n  border:1px solid rgba(164,181,224,.155);background:rgba(255,255,255,.04);color:#dde4f2;\n  font-size:12.5px;line-height:1;font-weight:560;letter-spacing:.015em;white-space:nowrap;cursor:pointer;\n  box-shadow:inset 0 1px 0 rgba(255,255,255,.055);\n  transition:transform .22s var(--ds-ease),background-color .25s ease,border-color .25s ease,color .25s ease,box-shadow .25s ease;\n}\n.desktop-sync-page .retry:hover:not(:disabled){background:rgba(255,255,255,.075);border-color:var(--ds-tone-ring);color:#fff;transform:translateY(-1px);box-shadow:inset 0 1px 0 rgba(255,255,255,.08),0 8px 18px -10px rgba(0,0,0,.7)}\n.desktop-sync-page .retry:active:not(:disabled){transform:translateY(0) scale(.97)}\n.desktop-sync-page .retry:focus-visible{outline:2px solid #9eaeff;outline-offset:3px}\n.desktop-sync-page .retry:disabled{cursor:progress;color:var(--ds-tone);border-color:var(--ds-tone-ring);background:var(--ds-tone-soft)}\n.desktop-sync-page .retry-icon{width:14px;height:14px;flex:none;transition:transform .45s var(--ds-ease)}\n.desktop-sync-page .retry:hover:not(:disabled) .retry-icon{transform:rotate(90deg)}\n.desktop-sync-page .retry.is-busy .retry-icon{animation:spin .72s linear infinite}\n.desktop-sync-page .retry-label{display:inline-block}\n\n.desktop-sync-page .sync-note{display:flex;align-items:flex-start;gap:8px;margin:15px 0 0;padding-top:12px;border-top:1px solid rgba(160,176,216,.085);color:#738097;font-size:11.5px;line-height:1.68;letter-spacing:.004em}\n.desktop-sync-page .sync-note svg{flex:none;width:14px;height:14px;margin-top:2px;color:#7987a1}\n.desktop-sync-page .sync-note p{margin:0}\n\n.desktop-sync-page .exclusions{margin-top:10px;padding-top:1px;border-top:1px solid var(--ds-line-soft)}\n.desktop-sync-page .details-toggle{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:9px 2px 6px;border:0;border-radius:8px;background:transparent;color:#99a6bd;font-size:12px;line-height:1.5;font-weight:530;letter-spacing:.012em;cursor:pointer;text-align:left;transition:color .22s ease}\n.desktop-sync-page .details-toggle:hover{color:#d5dcea}\n.desktop-sync-page .details-toggle:focus-visible{outline:2px solid #9eaeff;outline-offset:2px}\n.desktop-sync-page .chevron{flex:none;width:15px;height:15px;color:#75839c;transition:transform .42s var(--ds-ease),color .25s ease}\n.desktop-sync-page .details-toggle:hover .chevron{color:#a9b7d4}\n.desktop-sync-page .details.open .chevron{transform:rotate(180deg);color:#b7c3df}\n.desktop-sync-page .details-panel{display:grid;grid-template-rows:0fr;transition:grid-template-rows .42s var(--ds-ease)}\n.desktop-sync-page .details-inner{min-height:0;overflow:hidden}\n.desktop-sync-page .exclusion-list{list-style:none;margin:0;padding:3px 0 4px;display:flex;flex-direction:column;gap:7px;opacity:0;transform:translateY(-4px);transition:opacity .26s ease,transform .34s var(--ds-ease)}\n.desktop-sync-page .details.open .exclusion-list{opacity:1;transform:none;transition-delay:.05s}\n.desktop-sync-page .exclusion-list li{position:relative;padding-left:14px;font-family:var(--ds-mono);font-size:10.8px;line-height:1.68;letter-spacing:-.008em;color:#7b879e;overflow-wrap:anywhere}\n.desktop-sync-page .exclusion-list li::before{content:\"\";position:absolute;left:1px;top:.8em;width:5px;height:1px;border-radius:1px;background:#5d6a82}\n\n/* ── Toast ── */\n.desktop-sync-page .toast{\n  position:fixed;left:50%;bottom:26px;z-index:30;display:inline-flex;align-items:center;gap:8px;max-width:calc(100vw - 32px);\n  padding:9px 15px 9px 10px;border-radius:999px;border:1px solid rgba(158,174,216,.15);\n  background:rgba(24,30,42,.9);color:#dce3f0;font-size:12.5px;font-weight:520;line-height:1.4;letter-spacing:.01em;\n  box-shadow:0 18px 40px -14px rgba(0,0,0,.7),inset 0 1px 0 rgba(255,255,255,.065);\n  -webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);\n  opacity:0;transform:translate(-50%,14px) scale(.96);pointer-events:none;\n  transition:opacity .26s ease,transform .36s var(--ds-ease);white-space:nowrap;\n}\n.desktop-sync-page .toast.show{opacity:1;transform:translate(-50%,0) scale(1)}\n.desktop-sync-page .toast-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:rgba(103,216,180,.13);color:#7fe0c3}\n.desktop-sync-page .toast-icon svg{width:11px;height:11px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}\n\n/* ── Keyframes ── */\n@keyframes spin{to{transform:rotate(360deg)}}\n@keyframes draw{to{stroke-dashoffset:0}}\n@keyframes flowDot{0%{transform:translateX(0);opacity:0}14%{opacity:1}84%{opacity:1}100%{transform:translateX(32px);opacity:0}}\n@keyframes dotPulse{0%,100%{box-shadow:0 0 0 3px var(--ds-tone-soft)}50%{box-shadow:0 0 0 5px transparent}}\n@keyframes dotBreathe{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.82)}}\n@keyframes pillSettle{0%{box-shadow:0 0 0 0 var(--ds-tone-ring)}100%{box-shadow:0 0 0 8px transparent}}\n@keyframes glyphNod{0%{transform:rotate(-14deg) scale(.94)}100%{transform:rotate(0) scale(1)}}\n@keyframes timeIn{0%{opacity:0;transform:translateY(-5px)}100%{opacity:1;transform:none}}\n@keyframes valuePop{0%{opacity:.35;transform:translateY(4px) scale(.92);color:var(--ds-tone)}100%{opacity:1;transform:none;color:#eef2fb}}\n@keyframes countBump{0%{transform:scale(.8)}100%{transform:scale(1)}}\n\n/* ── Responsive ── */\n@media (max-width:760px){\n  .desktop-sync-page .shell{padding:30px 20px 56px}\n  .desktop-sync-page .remote-grid{grid-template-columns:1fr;gap:14px}\n  .desktop-sync-page .remote-card{padding:21px 21px 16px}\n  .desktop-sync-page .panel{padding:22px 20px 18px}\n}\n@media (max-width:600px){\n  .desktop-sync-page .shell{padding:26px 16px 48px}\n  .desktop-sync-page .panel{padding:20px 16px 16px;border-radius:22px}\n  .desktop-sync-page .panel::before{left:20px;right:20px}\n  .desktop-sync-page .plugin-row{column-gap:11px;padding-left:9px;padding-right:9px}\n  .desktop-sync-page .title-row h2{font-size:16.5px}\n  .desktop-sync-page .plugin-list{max-height:322px}\n  .desktop-sync-page .remote-heading{margin-top:26px}\n  .desktop-sync-page .search-box{padding-right:8px}\n}\n@media (max-width:440px){\n  .desktop-sync-page .plugin-row:not(.locked){grid-template-columns:22px minmax(0,1fr);grid-template-areas:\"check names\" \"side side\";row-gap:7px;padding:10px 9px 9px}\n  .desktop-sync-page .plugin-row:not(.locked) .side{justify-content:flex-start;padding-left:33px}\n  .desktop-sync-page .plugin-row:not(.locked) .save-state{width:0}\n  .desktop-sync-page .plugin-row:not(.locked) .is-saving .save-state, .desktop-sync-page .plugin-row:not(.locked) .is-saved .save-state{width:18px}\n  .desktop-sync-page .plugin-row:not(.locked) .save-state .save-text{display:none}\n  .desktop-sync-page .plugin-row.locked{grid-template-columns:22px minmax(0,1fr);grid-template-areas:\"check names\" \"side side\";row-gap:7px;padding:10px 9px 9px}\n  .desktop-sync-page .plugin-row.locked .side{justify-content:flex-start;padding-left:33px}\n  .desktop-sync-page .lede{font-size:13.5px}\n  .desktop-sync-page .flow-chip{height:28px}\n  .desktop-sync-page .plugin-list{max-height:336px}\n}\n@media (max-width:380px){\n  .desktop-sync-page .shell{padding-left:13px;padding-right:13px}\n  .desktop-sync-page .panel{padding-left:13px;padding-right:13px}\n  .desktop-sync-page .remote-card{padding:18px 16px 14px}\n  .desktop-sync-page .remote-glyph{width:31px;height:31px;border-radius:10px}\n  .desktop-sync-page .remote-id{gap:9px}\n  .desktop-sync-page .remote-id h3{font-size:13.5px}\n  .desktop-sync-page .status-pill{min-width:75px;padding:0 8px 0 7px;height:26px;font-size:11px}\n  .desktop-sync-page .card-foot{gap:7px}\n  .desktop-sync-page .metric{min-width:36px;padding-right:10px}\n  .desktop-sync-page .metric + .metric{padding-left:10px}\n  .desktop-sync-page .metric-value{font-size:20px}\n  .desktop-sync-page .retry{min-width:99px;padding:0 10px;font-size:12px}\n  .desktop-sync-page .search-hint{display:none}\n  .desktop-sync-page .excluded-badge{padding:0 8px;font-size:11px}\n}\n@media (prefers-reduced-motion:reduce){\n  .desktop-sync-page *, .desktop-sync-page *::before, .desktop-sync-page *::after{animation-duration:.001ms !important;animation-iteration-count:1 !important;transition-duration:.001ms !important;scroll-behavior:auto !important}\n  .desktop-sync-page .remote-card:hover{transform:none}\n  .desktop-sync-page .flow-track i{opacity:1;transform:translateX(16px)}\n}\n\n/* Production card-fluid integration */\n.desktop-sync-page{margin:0 auto;min-height:0;overflow:hidden;position:relative;isolation:isolate;border-radius:24px;max-width:100%}\n.desktop-sync-page::before{position:absolute}\n.desktop-sync-page .shell{padding:30px 24px 46px}\n.desktop-sync-page .remote-grid{grid-template-columns:repeat(auto-fit,minmax(280px,1fr))}\n.desktop-sync-page .remote-id>div{min-width:0}\n.desktop-sync-page .remote-id h3{overflow:hidden;text-overflow:ellipsis}\n.desktop-sync-page .remote-card[data-state=\"attention\"],.desktop-sync-page .remote-card[data-state=\"error\"]{--ds-tone:#ef9f9a;--ds-tone-soft:rgba(239,159,154,.10);--ds-tone-ring:rgba(239,159,154,.21)}\n.desktop-sync-page .remote-card[data-state=\"attention\"] .pill-dot,.desktop-sync-page .remote-card[data-state=\"error\"] .pill-dot{animation:dotPulse 2.5s ease-in-out infinite}\n.desktop-sync-page .remote-card.focused{outline:2px solid rgba(139,156,255,.55);outline-offset:4px}\n.desktop-sync-page .tag-excluded{color:#b8c3eb;background:rgba(139,156,255,.085);border-color:rgba(139,156,255,.16)}\n.desktop-sync-page .sync-issues{display:flex;flex-direction:column;gap:6px;margin-top:14px}\n.desktop-sync-page .sync-issue{margin:0;padding:7px 10px;border-radius:9px;border:1px solid var(--ds-tone-ring);background:var(--ds-tone-soft);color:var(--ds-tone);font-size:11.5px;line-height:1.55;overflow-wrap:anywhere}\n.desktop-sync-page .exclusion-empty{margin:4px 0 2px;padding-left:14px;color:#7b879e;font-size:11px;line-height:1.6}\n.desktop-sync-page .inline-error{margin:14px 2px 0;color:#ef9f9a;font-size:12px}\n.desktop-sync-page .no-targets{margin:0;padding:18px 20px;border-radius:16px;border:1px solid rgba(156,173,217,.13);background:rgba(20,25,36,.65);color:#96a3ba;font-size:12.5px;line-height:1.7}\n.desktop-sync-page .plugin-list{scrollbar-color:rgba(139,154,190,.35) transparent;scrollbar-width:thin}\n\n/* Adaptive skin integration: inherit DSH foreground and use translucent tinted surfaces */\n.desktop-sync-page{\n  --ds-bg:transparent;\n  --ds-text:currentColor;\n  --ds-text-2:color-mix(in srgb,currentColor 72%,transparent);\n  --ds-muted:color-mix(in srgb,currentColor 60%,transparent);\n  --ds-faint:color-mix(in srgb,currentColor 48%,transparent);\n  --ds-accent:#89b4fa;\n  --ds-mint:#a6e3a1;\n  --ds-amber:#f9e2af;\n  --ds-line:color-mix(in srgb,currentColor 11%,transparent);\n  --ds-line-soft:color-mix(in srgb,currentColor 7%,transparent);\n  background:transparent;\n  color:inherit;\n  border-radius:0;\n  overflow:visible;\n  margin:0 auto;\n}\n.desktop-sync-page::before{display:none}\n.desktop-sync-page .shell{padding:14px 2px 32px}\n.desktop-sync-page .page-head{margin-bottom:18px}\n.desktop-sync-page .eyebrow{color:color-mix(in srgb,currentColor 56%,transparent);font-size:11px;letter-spacing:.08em}\n.desktop-sync-page .eyebrow-mark{color:#89b4fa}\n.desktop-sync-page .eyebrow .sep{color:color-mix(in srgb,currentColor 32%,transparent)}\n.desktop-sync-page h1{margin:8px 0 0;width:auto;font-size:clamp(25px,3vw,30px);line-height:1.25;letter-spacing:-.02em;background:none;color:inherit;-webkit-text-fill-color:currentColor}\n.desktop-sync-page .head-bottom{align-items:center;gap:8px 16px;margin-top:8px}\n.desktop-sync-page .lede{flex:1 1 460px;max-width:none;font-size:13px;line-height:1.65;color:color-mix(in srgb,currentColor 66%,transparent)}\n.desktop-sync-page .flow-chip{height:28px;padding:0 11px;margin-bottom:0;border-color:color-mix(in srgb,currentColor 13%,transparent);background:color-mix(in srgb,currentColor 4%,transparent);color:color-mix(in srgb,currentColor 56%,transparent);font-size:11px}\n.desktop-sync-page .flow-chip b{color:color-mix(in srgb,currentColor 80%,transparent)}\n.desktop-sync-page .flow-track{background:color-mix(in srgb,currentColor 20%,transparent)}\n.desktop-sync-page .flow-track::after{border-color:color-mix(in srgb,currentColor 48%,transparent)}\n.desktop-sync-page .flow-track i{background:#89b4fa;box-shadow:0 0 7px color-mix(in srgb,#89b4fa 65%,transparent)}\n.desktop-sync-page .panel{padding:20px 20px 16px;border-radius:20px;border-color:color-mix(in srgb,currentColor 11%,transparent);background:color-mix(in srgb,currentColor 4%,transparent);box-shadow:none;-webkit-backdrop-filter:none;backdrop-filter:none}\n.desktop-sync-page .panel::before{left:22px;right:22px;background:linear-gradient(90deg,transparent,color-mix(in srgb,#b4befe 32%,transparent),transparent)}\n.desktop-sync-page .title-row h2{font-size:16px;font-weight:650;color:inherit}\n.desktop-sync-page .excluded-badge{border-color:color-mix(in srgb,#89b4fa 25%,transparent);background:color-mix(in srgb,#89b4fa 11%,transparent);color:#89b4fa}\n.desktop-sync-page .excluded-badge .dot{background:#89b4fa;box-shadow:0 0 0 3px color-mix(in srgb,#89b4fa 17%,transparent)}\n.desktop-sync-page .section-desc{margin-top:6px;color:color-mix(in srgb,currentColor 60%,transparent)}\n.desktop-sync-page .locked-group{margin-top:14px;border-radius:14px;border-color:color-mix(in srgb,currentColor 8%,transparent);background:color-mix(in srgb,currentColor 2%,transparent);box-shadow:none}\n.desktop-sync-page .locked-group .row-wrap + .row-wrap{border-color:color-mix(in srgb,currentColor 6%,transparent)}\n.desktop-sync-page .plugin-row{min-height:56px}\n.desktop-sync-page .plugin-row.locked{min-height:52px}\n.desktop-sync-page .plugin-name{color:inherit}\n.desktop-sync-page .pkg{color:color-mix(in srgb,currentColor 52%,transparent)}\n.desktop-sync-page .locked .plugin-name{color:color-mix(in srgb,currentColor 82%,transparent)}\n.desktop-sync-page .locked .pkg{color:color-mix(in srgb,currentColor 48%,transparent)}\n.desktop-sync-page label.plugin-row:hover{background:color-mix(in srgb,currentColor 5%,transparent)}\n.desktop-sync-page label.plugin-row:active{background:color-mix(in srgb,currentColor 8%,transparent)}\n.desktop-sync-page .plugin-row.is-excluded{background:color-mix(in srgb,#89b4fa 10%,transparent)}\n.desktop-sync-page .plugin-row::before{background:linear-gradient(180deg,#b4befe,#89b4fa)}\n.desktop-sync-page .plugin-row.locked:hover{background:color-mix(in srgb,currentColor 3%,transparent)}\n.desktop-sync-page .check{border-color:color-mix(in srgb,currentColor 34%,transparent);background:color-mix(in srgb,currentColor 3%,transparent);box-shadow:none}\n.desktop-sync-page .check::before{background:linear-gradient(140deg,#b4befe 0%,#89b4fa 100%)}\n.desktop-sync-page .check path{stroke:#11111b}\n.desktop-sync-page label.plugin-row:hover input:not(:checked):not(:disabled) + .check{border-color:#89b4fa;background:color-mix(in srgb,#89b4fa 10%,transparent)}\n.desktop-sync-page label.plugin-row:hover input:checked + .check{box-shadow:0 4px 12px -4px color-mix(in srgb,#89b4fa 50%,transparent)}\n.desktop-sync-page input:checked + .check{box-shadow:0 3px 10px -4px color-mix(in srgb,#89b4fa 50%,transparent)}\n.desktop-sync-page input:checked + .check::before{background:linear-gradient(140deg,#b4befe 0%,#89b4fa 100%)}\n.desktop-sync-page input:focus-visible + .check,.desktop-sync-page .check-hit:focus-within .check{outline-color:#89b4fa}\n.desktop-sync-page input:checked:disabled + .check{border-color:color-mix(in srgb,currentColor 18%,transparent);background:color-mix(in srgb,currentColor 12%,transparent);box-shadow:none}\n.desktop-sync-page input:checked:disabled + .check::before{background:linear-gradient(140deg,color-mix(in srgb,currentColor 46%,transparent),color-mix(in srgb,currentColor 32%,transparent))}\n.desktop-sync-page input:checked:disabled + .check path{stroke:color-mix(in srgb,currentColor 86%,transparent)}\n.desktop-sync-page .tag-auto{color:color-mix(in srgb,currentColor 60%,transparent);background:color-mix(in srgb,currentColor 6%,transparent);border-color:color-mix(in srgb,currentColor 9%,transparent)}\n.desktop-sync-page .tag-preset{color:#f9e2af;background:color-mix(in srgb,#f9e2af 10%,transparent);border-color:color-mix(in srgb,#f9e2af 20%,transparent)}\n.desktop-sync-page .tag-excluded{color:#b4befe;background:color-mix(in srgb,#b4befe 11%,transparent);border-color:color-mix(in srgb,#b4befe 20%,transparent)}\n.desktop-sync-page .tag-warn{color:#fab387;background:color-mix(in srgb,#fab387 10%,transparent);border-color:color-mix(in srgb,#fab387 20%,transparent)}\n.desktop-sync-page .tag-lock{color:color-mix(in srgb,currentColor 64%,transparent);background:color-mix(in srgb,currentColor 7%,transparent);border-color:color-mix(in srgb,currentColor 10%,transparent)}\n.desktop-sync-page .tag-web{color:#89b4fa;background:color-mix(in srgb,#89b4fa 10%,transparent);border-color:color-mix(in srgb,#89b4fa 18%,transparent)}\n.desktop-sync-page .tag-desk{color:#cba6f7;background:color-mix(in srgb,#cba6f7 10%,transparent);border-color:color-mix(in srgb,#cba6f7 18%,transparent)}\n.desktop-sync-page .save-spinner{border-color:color-mix(in srgb,currentColor 18%,transparent);border-top-color:#89b4fa}\n.desktop-sync-page .save-check,.desktop-sync-page .is-saved .save-state{color:#a6e3a1}\n.desktop-sync-page .search-box{height:42px;border-radius:12px;border-color:color-mix(in srgb,currentColor 12%,transparent);background:color-mix(in srgb,currentColor 3.5%,transparent)}\n.desktop-sync-page .search-box:hover{border-color:color-mix(in srgb,currentColor 21%,transparent)}\n.desktop-sync-page .search-box:focus-within{border-color:color-mix(in srgb,#89b4fa 70%,transparent);background:color-mix(in srgb,currentColor 4.5%,transparent);box-shadow:0 0 0 3px color-mix(in srgb,#89b4fa 15%,transparent)}\n.desktop-sync-page .search-icon{color:color-mix(in srgb,currentColor 50%,transparent)}\n.desktop-sync-page .search-box:focus-within .search-icon{color:#89b4fa}\n.desktop-sync-page #dsPluginSearch{color:inherit;caret-color:#89b4fa}\n.desktop-sync-page #dsPluginSearch::placeholder{color:color-mix(in srgb,currentColor 46%,transparent)}\n.desktop-sync-page .search-hint{color:color-mix(in srgb,currentColor 52%,transparent);border-color:color-mix(in srgb,currentColor 12%,transparent);background:color-mix(in srgb,currentColor 3%,transparent)}\n.desktop-sync-page .search-wrap.has-query .search-hint{color:color-mix(in srgb,currentColor 64%,transparent)}\n.desktop-sync-page .clear-search{background:color-mix(in srgb,currentColor 7%,transparent);color:color-mix(in srgb,currentColor 66%,transparent)}\n.desktop-sync-page .clear-search:hover{background:color-mix(in srgb,currentColor 13%,transparent);color:inherit}\n.desktop-sync-page .search-box button:focus-visible,.desktop-sync-page .empty-clear:focus-visible{outline-color:#89b4fa}\n.desktop-sync-page .list-shell::after{display:none}\n.desktop-sync-page .plugin-list{max-height:330px;scrollbar-color:color-mix(in srgb,currentColor 22%,transparent) transparent}\n.desktop-sync-page .plugin-list::-webkit-scrollbar-thumb{background:color-mix(in srgb,currentColor 20%,transparent)}\n.desktop-sync-page .plugin-list:hover::-webkit-scrollbar-thumb{background:color-mix(in srgb,currentColor 30%,transparent)}\n.desktop-sync-page .empty-icon{color:color-mix(in srgb,currentColor 60%,transparent);background:color-mix(in srgb,currentColor 5%,transparent);border-color:color-mix(in srgb,currentColor 9%,transparent)}\n.desktop-sync-page .empty-title{color:inherit}\n.desktop-sync-page .empty-desc{color:color-mix(in srgb,currentColor 55%,transparent)}\n.desktop-sync-page .empty-clear{color:#89b4fa;border-color:color-mix(in srgb,#89b4fa 24%,transparent);background:color-mix(in srgb,#89b4fa 10%,transparent)}\n.desktop-sync-page .empty-clear:hover{background:color-mix(in srgb,#89b4fa 16%,transparent);border-color:color-mix(in srgb,#89b4fa 34%,transparent)}\n.desktop-sync-page .remote-section{margin-top:22px}\n.desktop-sync-page .remote-heading{margin-bottom:12px}\n.desktop-sync-page .remote-heading h2{font-size:14.5px;color:inherit}\n.desktop-sync-page .remote-heading span{color:color-mix(in srgb,currentColor 52%,transparent)}\n.desktop-sync-page .remote-grid{gap:14px}\n.desktop-sync-page .remote-card{\n  --ds-tone:#a6e3a1;--ds-tone-soft:color-mix(in srgb,#a6e3a1 12%,transparent);--ds-tone-ring:color-mix(in srgb,#a6e3a1 25%,transparent);\n  padding:18px 18px 14px;border-radius:18px;border-color:color-mix(in srgb,currentColor 11%,transparent);\n  background:radial-gradient(130% 100% at 100% 0%,var(--ds-tone-soft),transparent 56%),color-mix(in srgb,currentColor 3.5%,transparent);\n  box-shadow:none;-webkit-backdrop-filter:none;backdrop-filter:none;\n}\n.desktop-sync-page .remote-card[data-state=\"pending\"]{--ds-tone:#f9e2af;--ds-tone-soft:color-mix(in srgb,#f9e2af 12%,transparent);--ds-tone-ring:color-mix(in srgb,#f9e2af 26%,transparent)}\n.desktop-sync-page .remote-card[data-state=\"attention\"]{--ds-tone:#fab387;--ds-tone-soft:color-mix(in srgb,#fab387 11%,transparent);--ds-tone-ring:color-mix(in srgb,#fab387 26%,transparent)}\n.desktop-sync-page .remote-card[data-state=\"error\"]{--ds-tone:#f38ba8;--ds-tone-soft:color-mix(in srgb,#f38ba8 11%,transparent);--ds-tone-ring:color-mix(in srgb,#f38ba8 26%,transparent)}\n@media (hover:hover){.desktop-sync-page .remote-card:hover{transform:translateY(-2px);border-color:color-mix(in srgb,currentColor 18%,transparent);box-shadow:none}}\n.desktop-sync-page .remote-card::after{background:linear-gradient(90deg,transparent,var(--ds-tone-ring),transparent)}\n.desktop-sync-page .remote-glyph{color:#89b4fa;background:color-mix(in srgb,#89b4fa 11%,transparent);border-color:color-mix(in srgb,#89b4fa 17%,transparent);box-shadow:none}\n.desktop-sync-page .remote-id h3{color:inherit}\n.desktop-sync-page .last-sync{color:color-mix(in srgb,currentColor 52%,transparent)}\n.desktop-sync-page .last-sync time{color:color-mix(in srgb,currentColor 76%,transparent)}\n.desktop-sync-page .metric-value{color:inherit}\n.desktop-sync-page .metric-label{color:color-mix(in srgb,currentColor 54%,transparent)}\n.desktop-sync-page .metric + .metric{border-color:color-mix(in srgb,currentColor 9%,transparent)}\n.desktop-sync-page .retry{height:34px;border-radius:10px;border-color:color-mix(in srgb,currentColor 16%,transparent);background:color-mix(in srgb,currentColor 4%,transparent);color:inherit;box-shadow:none}\n.desktop-sync-page .retry:hover:not(:disabled){background:color-mix(in srgb,currentColor 8%,transparent);border-color:var(--ds-tone-ring);color:inherit;box-shadow:none}\n.desktop-sync-page .retry:focus-visible{outline-color:#89b4fa}\n.desktop-sync-page .retry:disabled{color:var(--ds-tone);border-color:var(--ds-tone-ring);background:var(--ds-tone-soft)}\n.desktop-sync-page .sync-note{color:color-mix(in srgb,currentColor 55%,transparent);border-color:color-mix(in srgb,currentColor 8%,transparent)}\n.desktop-sync-page .sync-note svg{color:color-mix(in srgb,currentColor 48%,transparent)}\n.desktop-sync-page .sync-issue{border-color:var(--ds-tone-ring);background:var(--ds-tone-soft);color:var(--ds-tone)}\n.desktop-sync-page .details-toggle{color:color-mix(in srgb,currentColor 64%,transparent)}\n.desktop-sync-page .details-toggle:hover{color:inherit}\n.desktop-sync-page .details-toggle:focus-visible{outline-color:#89b4fa}\n.desktop-sync-page .chevron{color:color-mix(in srgb,currentColor 46%,transparent)}\n.desktop-sync-page .details-toggle:hover .chevron{color:color-mix(in srgb,currentColor 74%,transparent)}\n.desktop-sync-page .details.open .chevron{color:#b4befe}\n.desktop-sync-page .details.open .details-panel{grid-template-rows:1fr}\n.desktop-sync-page .exclusion-list li{color:color-mix(in srgb,currentColor 55%,transparent)}\n.desktop-sync-page .exclusion-list li::before{background:color-mix(in srgb,currentColor 32%,transparent)}\n.desktop-sync-page .exclusion-empty{color:color-mix(in srgb,currentColor 52%,transparent)}\n.desktop-sync-page .no-targets{border-color:color-mix(in srgb,currentColor 11%,transparent);background:color-mix(in srgb,currentColor 3.5%,transparent);color:color-mix(in srgb,currentColor 60%,transparent)}\n.desktop-sync-page .toast{background:#313244;color:#cdd6f4;border-color:rgba(205,214,244,.16);box-shadow:0 16px 36px -14px rgba(17,17,27,.5),inset 0 1px 0 rgba(255,255,255,.055)}\n.desktop-sync-page .toast-icon{background:rgba(166,227,161,.14);color:#a6e3a1}\n.desktop-sync-page .inline-error{color:#f38ba8}\n.desktop-sync-page .plugin-list{padding-bottom:24px;-webkit-mask-image:linear-gradient(to bottom,#000 0,#000 calc(100% - 34px),transparent 100%);mask-image:linear-gradient(to bottom,#000 0,#000 calc(100% - 34px),transparent 100%)}\n.desktop-sync-page .list-shell.at-end .plugin-list,.desktop-sync-page .list-shell.is-empty .plugin-list{-webkit-mask-image:none;mask-image:none}\n";

const DESKTOP_SYNC_TEXT = {
  zh: {
    nav: 'Desktop 同步',
    eyebrow: '全局设置',
    title: 'Desktop 同步',
    subtitle: 'Desktop 是唯一来源。插件与设置在 Desktop 修改后自动同步到远端 Web Host，需要时立即重启。',
    flowLeft: 'Desktop',
    flowRight: 'Web Host',
    whitelist: '不同步到全部 Web 远端',
    whitelistHint: '勾选表示该插件整项不参与同步；取消勾选后恢复严格镜像。基础设施组件已锁定。',
    excludedPrefix: '已排除 ',
    excludedSuffix: ' 项',
    excludedTitle: '白名单中已勾选的插件数量',
    lockedGroupLabel: '已锁定的基础设施组件',
    listLabel: '可同步插件',
    locked: '基础设施 · 锁定',
    desktopOnly: '仅 Desktop',
    webOnly: '仅 Web',
    search: '搜索插件名称或包名…',
    searchLabel: '搜索插件名称或包名',
    totalCount: (n) => `共 ${n} 项`,
    searchCount: (visible, total) => `${visible} / ${total} 项`,
    clearSearch: '清空搜索',
    emptyTitle: '没有找到匹配的插件',
    emptyDesc: (total) => `换个关键词试试，或清空搜索查看全部 ${total} 个插件。`,
    autoTag: '自动同步',
    excludedTag: '不同步',
    presetTag: '预置 Desktop 专属',
    incompatibleTag: '实测当前版本不可用',
    saving: '保存中',
    saved: '已保存',
    toastExcluded: (title) => `已移出同步范围：「${title}」`,
    toastRestored: (title) => `已恢复自动同步：「${title}」`,
    targets: '远端同步状态',
    remoteCount: (n) => `${n} 个远端`,
    noTargets: '连接远端后会自动对齐，无需手动操作。',
    synced: '已同步',
    pending: '待同步',
    syncing: '同步中…',
    attention: '需要处理',
    error: '同步出错',
    retry: '重试同步',
    lastSyncPrefix: '最近同步 · ',
    today: '今天',
    yesterday: '昨天',
    neverSynced: '尚未同步',
    pluginMetric: '插件',
    configMetric: '配置',
    preferenceMetric: '偏好',
    loginHint: 'OAuth、订阅登录与 Cookie 不会复制；相关账号需在远端单独登录一次。',
    autoExcluded: (n) => `自动排除项（${n}）`,
    autoExcludedHint: '仅记录可查看，不打扰、不计入待处理。机器专属值保留远端原值。',
    noExcluded: '暂无自动排除项。',
    loading: '正在读取同步状态…',
    loadFailed: '无法读取 Desktop 同步状态。',
    actionFailed: '操作失败，请重试。',
    reasons: {
      'machine-specific': '机器专属值',
      'secret-or-credential': '凭据或秘密字段',
      'local-source': '本机路径或本机包源',
      'official': '随 DSH 安装的官方包',
      'desktop-only': '仅 Desktop',
      'rejected-by-host': '远端 Host 拒绝的配置项',
      'preserved-remote': '保留远端原值',
      'REMOTE_SYNC_CREDENTIAL_FAILED': 'API Key / Token 同步失败',
      'REMOTE_SYNC_INSTALL_FAILED': '插件安装失败',
      'REMOTE_SYNC_CONFIG_INVALID': '配置未通过远端校验',
      'DESKTOP_SYNC_FAILED': '同步暂时失败',
      'SSH_CONNECTION_FAILED': 'SSH 连接中断或握手失败',
      'SSH_CHANNEL_FAILED': 'SSH 通道暂时不可用',
      'SSH_EXEC_FAILED': 'SSH 远程命令执行失败',
      'SSH_SFTP_FAILED': 'SSH 文件传输失败',
      'SSH_UPLOAD_FAILED': 'SSH 上传失败',
      'SSH_PROTOCOL_ERROR': 'SSH 协议错误',
      'REMOTE_SYNC_EXEC_FAILED': 'SSH 远程命令未能完成',
    },
    scopes: { config: '配置', preference: '偏好', plugin: '插件', apply: '应用', credential: '凭据' },
  },
  en: {
    nav: 'Desktop sync',
    eyebrow: 'Global settings',
    title: 'Desktop sync',
    subtitle: 'Desktop is the only source. Plugins and settings changed there sync automatically to remote Web Hosts, restarting immediately when needed.',
    flowLeft: 'Desktop',
    flowRight: 'Web Host',
    whitelist: 'Do not sync to any Web remote',
    whitelistHint: 'Checked plugins are exempt as a whole; clearing a check restores the strict mirror. Infrastructure is locked.',
    excludedPrefix: 'Excluded ',
    excludedSuffix: ' items',
    excludedTitle: 'Number of checked plugins in the exclusion whitelist',
    lockedGroupLabel: 'Locked infrastructure components',
    listLabel: 'Syncable plugins',
    locked: 'Infrastructure · locked',
    desktopOnly: 'Desktop only',
    webOnly: 'Web only',
    search: 'Search plugin name or package…',
    searchLabel: 'Search plugin name or package',
    totalCount: (n) => `${n} total`,
    searchCount: (visible, total) => `${visible} / ${total}`,
    clearSearch: 'Clear search',
    emptyTitle: 'No matching plugins',
    emptyDesc: (total) => 'Try another keyword, or clear search to view all ' + total + ' plugins.',
    autoTag: 'Auto-sync',
    excludedTag: 'Not synced',
    presetTag: 'Desktop-only preset',
    incompatibleTag: 'Unavailable on target',
    saving: 'Saving',
    saved: 'Saved',
    toastExcluded: (title) => `Excluded from sync: “${title}”`,
    toastRestored: (title) => `Restored to auto-sync: “${title}”`,
    targets: 'Remote sync status',
    remoteCount: (n) => (n === 1 ? '1 remote' : `${n} remotes`),
    noTargets: 'Connect a remote to align automatically.',
    synced: 'Synced', pending: 'Pending', syncing: 'Syncing…', attention: 'Needs attention', error: 'Sync error',
    retry: 'Retry sync',
    lastSyncPrefix: 'Last sync · ',
    today: 'Today',
    yesterday: 'Yesterday',
    neverSynced: 'Not synced yet',
    pluginMetric: 'Plugins', configMetric: 'Config', preferenceMetric: 'Preferences',
    loginHint: 'OAuth, subscription sign-ins and cookies are never copied; sign in once on each remote.',
    autoExcluded: (n) => `Automatic exclusions (${n})`,
    autoExcludedHint: 'Read-only record, never an alert. Machine-specific values keep the remote value.',
    noExcluded: 'No automatic exclusions yet.',
    loading: 'Loading sync state…',
    loadFailed: 'Unable to read Desktop sync state.',
    actionFailed: 'Action failed, please retry.',
    reasons: {
      'machine-specific': 'machine-specific value', 'secret-or-credential': 'secret or credential', 'local-source': 'local path or package source',
      'official': 'official package', 'desktop-only': 'Desktop only', 'rejected-by-host': 'rejected by remote Host', 'preserved-remote': 'remote value preserved',
      'REMOTE_SYNC_CREDENTIAL_FAILED': 'API Key / token sync failed',
      'REMOTE_SYNC_INSTALL_FAILED': 'plugin install failed',
      'REMOTE_SYNC_CONFIG_INVALID': 'config rejected by remote',
      'DESKTOP_SYNC_FAILED': 'sync temporarily failed',
      'SSH_CONNECTION_FAILED': 'SSH connection interrupted or handshake failed',
      'SSH_CHANNEL_FAILED': 'SSH channel temporarily unavailable',
      'SSH_EXEC_FAILED': 'SSH remote command failed',
      'SSH_SFTP_FAILED': 'SSH file transfer failed',
      'SSH_UPLOAD_FAILED': 'SSH upload failed',
      'SSH_PROTOCOL_ERROR': 'SSH protocol error',
      'REMOTE_SYNC_EXEC_FAILED': 'SSH remote command did not finish',
    },
    scopes: { config: 'Config', preference: 'Preference', plugin: 'Plugin', apply: 'Apply', credential: 'Credential' },
  },
};

const ICON = {
  tune: '<svg viewBox="0 0 24 24"><path d="M4 7h9M18.5 7H20M4 17h1.5M11 17h9"/><circle cx="15.5" cy="7" r="2.4"/><circle cx="8.2" cy="17" r="2.4"/></svg>',
  check: '<svg viewBox="0 0 16 16"><path d="M3.6 8.2 6.7 11 12.4 5.2"/></svg>',
  lock: '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2.4" y="5.3" width="7.2" height="5.2" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M4.1 5.3V4a1.9 1.9 0 0 1 3.8 0v1.3" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/></svg>',
  search: '<svg class="search-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="9" r="5.6"/><path d="m13.2 13.2 3.4 3.4"/></svg>',
  clear: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>',
  empty: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="9" cy="9" r="5.6"/><path d="m13.2 13.2 3.4 3.4M7 9h4"/></svg>',
  globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.4"/><path d="M3.6 12h16.8M12 3.6c2.3 2.3 3.4 5.2 3.4 8.4s-1.1 6.1-3.4 8.4c-2.3-2.3-3.4-5.2-3.4-8.4S9.7 5.9 12 3.6Z"/></svg>',
  server: '<svg viewBox="0 0 24 24"><rect x="3.8" y="4.6" width="16.4" height="6" rx="2"/><rect x="3.8" y="13.4" width="16.4" height="6" rx="2"/><path d="M7.3 7.6h.01M7.3 16.4h.01"/></svg>',
  retry: '<svg class="retry-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.1 7.1A5.3 5.3 0 1 0 12.4 11"/><path d="M13.3 3.2v4h-4"/></svg>',
  shield: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8 13.2 4v3.7c0 3-2.1 5.2-5.2 6.5-3.1-1.3-5.2-3.5-5.2-6.5V4L8 1.8Z"/><path d="M6.1 8.1 7.5 9.4l2.5-2.6"/></svg>',
  chevron: '<svg class="chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>',
  saveCheck: '<svg class="save-check" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.2 6.3 4.8 8.7 9.8 3.4"/></svg>',
  toastCheck: '<svg viewBox="0 0 14 14"><path d="M2.6 7.4 5.6 10.2 11.4 3.9"/></svg>',
};

function desktopSyncText(document) {
  return String(document?.documentElement?.lang ?? '').toLowerCase().startsWith('zh') ? DESKTOP_SYNC_TEXT.zh : DESKTOP_SYNC_TEXT.en;
}

function markup(React, source) {
  return React.createElement('span', { style: { display: 'contents' }, dangerouslySetInnerHTML: { __html: source } });
}

function formatSyncTime(value, copy, now = new Date()) {
  if (!value) return copy.neverSynced;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return copy.neverSynced;
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(now) - dayStart(date)) / 86400000);
  if (days === 0) return `${copy.today} ${time}`;
  if (days === 1) return `${copy.yesterday} ${time}`;
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${time}`;
}

export function createDesktopSyncSettings(React, { window, document }) {
  const h = React.createElement;
  let pendingFocusHostId = null;
  const timerSet = (fn, ms) => (typeof window?.setTimeout === 'function' ? window.setTimeout(fn, ms) : setTimeout(fn, ms));
  const timerClear = (id) => { if (id === null || id === undefined) return; if (typeof window?.clearTimeout === 'function') window.clearTimeout(id); else clearTimeout(id); };
  const request = async (path, body) => {
    const response = await window.fetch(`/api/ssh-remote/sync/${path}`, {
      method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin',
      headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let value = null;
    try { value = await response.json(); } catch { /* fixed error below */ }
    if (!response.ok || value?.ok !== true) throw Object.assign(new Error('sync request failed'), { code: value?.error?.code ?? 'DESKTOP_SYNC_FAILED' });
    return value;
  };
  function DesktopSyncPage() {
    const copy = desktopSyncText(document);
    const isZh = copy === DESKTOP_SYNC_TEXT.zh;
    const [state, setState] = React.useState(null);
    const [error, setError] = React.useState(null);
    const [query, setQuery] = React.useState('');
    const [saveStates, setSaveStates] = React.useState({});
    const [toast, setToast] = React.useState(null);
    const [retrying, setRetrying] = React.useState(() => new Set());
    const [justSynced, setJustSynced] = React.useState({});
    const [openExclusions, setOpenExclusions] = React.useState({});
    const [focusHost, setFocusHost] = React.useState(null);
    const [atEnd, setAtEnd] = React.useState(false);
    const alive = React.useRef(true);
    const rootRef = React.useRef(null);
    const searchRef = React.useRef(null);
    const listRef = React.useRef(null);
    const stateRef = React.useRef(null);
    const saveSeqRef = React.useRef({});
    const prevStatusRef = React.useRef({});
    const timersRef = React.useRef({ save: new Map(), saved: new Map(), retry: new Map(), settled: new Map(), toast: null });
    const applyState = React.useCallback((next) => { if (!alive.current) return; stateRef.current = next; setState(next); }, []);
    const refresh = React.useCallback(async () => {
      try { const next = await request('state'); if (alive.current) { applyState(next); setError(null); } }
      catch { if (alive.current) setError(copy.loadFailed); }
    }, [copy, applyState]);
    React.useEffect(() => {
      alive.current = true;
      void refresh();
      const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') void refresh(); }, 1600);
      return () => {
        alive.current = false;
        window.clearInterval(timer);
        const timers = timersRef.current;
        if (timers.toast !== null) timerClear(timers.toast);
        for (const map of [timers.save, timers.saved, timers.retry, timers.settled]) { for (const id of map.values()) timerClear(id); map.clear(); }
      };
    }, [refresh]);
    React.useEffect(() => {
      if (!pendingFocusHostId) return;
      setFocusHost(pendingFocusHostId);
      pendingFocusHostId = null;
    }, []);
    React.useEffect(() => {
      if (!focusHost || !state || !rootRef.current?.querySelector) return;
      const selector = `[data-sync-target^="${focusHost.replace(/["\\]/gu, '\\$&')}:"]`;
      const card = rootRef.current.querySelector(selector);
      card?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    }, [focusHost, state]);
    React.useEffect(() => {
      if (!state) return undefined;
      const prev = prevStatusRef.current;
      const next = {};
      let newlySynced = null;
      for (const target of state.targets ?? []) {
        next[target.key] = target.status;
        if (target.status === 'synced' && prev[target.key] && prev[target.key] !== 'synced') (newlySynced ??= []).push(target.key);
      }
      prevStatusRef.current = next;
      if (newlySynced) {
        setJustSynced((current) => { const updated = { ...current }; for (const key of newlySynced) updated[key] = true; return updated; });
        for (const key of newlySynced) {
          const old = timersRef.current.settled.get(key); if (old !== undefined) timerClear(old);
          const timer = timerSet(() => {
            timersRef.current.settled.delete(key);
            if (alive.current) setJustSynced((current) => { const updated = { ...current }; delete updated[key]; return updated; });
          }, 900);
          timersRef.current.settled.set(key, timer);
        }
      }
      return undefined;
    }, [state]);
    React.useEffect(() => {
      if (!state || retrying.size === 0) return;
      const done = [];
      for (const target of state.targets ?? []) if (retrying.has(target.key) && target.status !== 'pending' && target.status !== 'syncing') done.push(target.key);
      if (done.length === 0) return;
      setRetrying((current) => { const next = new Set(current); for (const key of done) next.delete(key); return next; });
      for (const key of done) { const timer = timersRef.current.retry.get(key); if (timer !== undefined) { timerClear(timer); timersRef.current.retry.delete(key); } }
    }, [state, retrying]);
    const showToast = React.useCallback((message) => {
      if (!alive.current) return;
      setToast({ message, id: Date.now() });
      if (timersRef.current.toast !== null) timerClear(timersRef.current.toast);
      timersRef.current.toast = timerSet(() => { timersRef.current.toast = null; if (alive.current) setToast(null); }, 2400);
    }, []);
    const updateScrollFade = React.useCallback(() => {
      const el = listRef.current;
      if (!el) return;
      const height = typeof el.clientHeight === 'number' ? el.clientHeight : 0;
      const scrollHeight = typeof el.scrollHeight === 'number' ? el.scrollHeight : 0;
      const top = typeof el.scrollTop === 'number' ? el.scrollTop : 0;
      setAtEnd(scrollHeight - top - height < 2);
    }, []);
    React.useEffect(() => {
      if (!state) return undefined;
      const timer = timerSet(updateScrollFade, 380);
      return () => timerClear(timer);
    }, [state, query, updateScrollFade]);
    React.useEffect(() => {
      if (typeof document?.addEventListener !== 'function') return undefined;
      const onKeyDown = (event) => {
        if (event.defaultPrevented || event.altKey) return;
        const target = event.target;
        const tag = String(target?.tagName ?? '').toUpperCase();
        const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable === true;
        const key = String(event.key ?? '').toLowerCase();
        if ((event.metaKey || event.ctrlKey) && key === 'k') {
          event.preventDefault();
          searchRef.current?.focus?.();
          searchRef.current?.select?.();
        } else if (key === '/' && !typing && !event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          searchRef.current?.focus?.();
        }
      };
      document.addEventListener('keydown', onKeyDown);
      return () => document.removeEventListener('keydown', onKeyDown);
    }, []);
    const localizedTitle = (plugin) => (isZh ? plugin.title ?? plugin.titleEn : plugin.titleEn ?? plugin.title) || plugin.name;
    const togglePlugin = async (plugin, checked) => {
      const previous = stateRef.current;
      if (!previous) return;
      const name = plugin.name;
      const title = localizedTitle(plugin);
      const seq = (saveSeqRef.current[name] ?? 0) + 1;
      saveSeqRef.current[name] = seq;
      const priorSave = timersRef.current.save.get(name); if (priorSave !== undefined) { timerClear(priorSave); timersRef.current.save.delete(name); }
      const priorSaved = timersRef.current.saved.get(name); if (priorSaved !== undefined) { timerClear(priorSaved); timersRef.current.saved.delete(name); }
      const optimistic = {
        ...previous,
        whitelist: checked ? [...new Set([...(previous.whitelist ?? []), name])] : (previous.whitelist ?? []).filter((item) => item !== name),
        plugins: (previous.plugins ?? []).map((item) => (item.name === name ? { ...item, checked } : item)),
      };
      stateRef.current = optimistic;
      setState(optimistic);
      setSaveStates((current) => ({ ...current, [name]: 'saving' }));
      try {
        const next = await request('whitelist', { name, checked });
        if (!alive.current || saveSeqRef.current[name] !== seq) return;
        if (checked !== (next.whitelist ?? []).includes(name)) throw new Error('whitelist');
        applyState(next);
        setSaveStates((current) => ({ ...current, [name]: 'saved' }));
        showToast(checked ? copy.toastExcluded(title) : copy.toastRestored(title));
        const timer = timerSet(() => {
          timersRef.current.saved.delete(name);
          if (!alive.current) return;
          setSaveStates((current) => { if (current[name] !== 'saved') return current; const updated = { ...current }; delete updated[name]; return updated; });
        }, 1600);
        timersRef.current.saved.set(name, timer);
      } catch {
        if (!alive.current || saveSeqRef.current[name] !== seq) return;
        stateRef.current = previous;
        setState(previous);
        setSaveStates((current) => { const updated = { ...current }; delete updated[name]; return updated; });
        showToast(copy.actionFailed);
      }
    };
    const retryTarget = async (target) => {
      const key = target.key;
      if (retrying.has(key)) return;
      setRetrying((current) => new Set(current).add(key));
      const old = timersRef.current.retry.get(key); if (old !== undefined) timerClear(old);
      try {
        const next = await request('retry', { hostId: target.hostId });
        if (!alive.current) return;
        applyState(next);
        const updated = (next.targets ?? []).find((item) => item.key === key);
        if (updated && updated.status !== 'pending' && updated.status !== 'syncing') {
          setRetrying((current) => { const updatedSet = new Set(current); updatedSet.delete(key); return updatedSet; });
          return;
        }
        const timer = timerSet(() => {
          timersRef.current.retry.delete(key);
          if (alive.current) setRetrying((current) => { const updatedSet = new Set(current); updatedSet.delete(key); return updatedSet; });
        }, 1800);
        timersRef.current.retry.set(key, timer);
      } catch {
        if (!alive.current) return;
        setRetrying((current) => { const updatedSet = new Set(current); updatedSet.delete(key); return updatedSet; });
        showToast(copy.actionFailed);
      }
    };
    const renderHeader = () => h('header', { className: 'page-head' },
      h('div', { className: 'eyebrow' },
        h('span', { className: 'eyebrow-mark', 'aria-hidden': 'true' }, markup(React, ICON.tune)),
        copy.eyebrow, h('span', { className: 'sep', 'aria-hidden': 'true' }, '/'), copy.title),
      h('h1', null, copy.title),
      h('div', { className: 'head-bottom' },
        h('p', { className: 'lede' }, copy.subtitle),
        h('div', { className: 'flow-chip', 'aria-hidden': 'true' },
          h('b', null, copy.flowLeft),
          h('span', { className: 'flow-track' }, h('i', null)),
          h('span', null, copy.flowRight))));
    if (!state) {
      return h('div', { className: 'desktop-sync-page', 'data-desktop-sync-page': '', ref: rootRef },
        h('style', null, DESKTOP_SYNC_CSS),
        h('main', { className: 'shell' }, renderHeader(),
          h('section', { className: 'panel', style: { padding: '28px 24px' } },
            h('p', { role: 'status', style: { margin: 0, color: '#96a3ba', fontSize: '13px' } }, error || copy.loading))));
    }
    const plugins = Array.isArray(state.plugins) ? state.plugins : [];
    const locked = plugins.filter((plugin) => plugin.locked);
    const allNormal = plugins.filter((plugin) => !plugin.locked);
    const needle = query.trim().toLowerCase();
    const matches = (plugin) => !needle || [plugin.name, plugin.title, plugin.titleEn].some((value) => typeof value === 'string' && value.toLowerCase().includes(needle));
    const visibleCount = allNormal.filter(matches).length;
    const excludedCount = allNormal.filter((plugin) => plugin.checked).length;
    const targets = Array.isArray(state.targets) ? state.targets : [];
    const statusLabel = (status) => copy[status] ?? status;
    const reasonText = (reason) => copy.reasons[reason] ?? reason;
    const tagFor = (plugin) => {
      if (plugin.autoIncompatible) return h('span', { className: 'tag tag-warn' }, copy.incompatibleTag);
      if (plugin.preset && plugin.checked) return h('span', { className: 'tag tag-preset' }, copy.presetTag);
      if (plugin.checked) return h('span', { className: 'tag tag-excluded' }, copy.excludedTag);
      return h('span', { className: 'tag tag-auto' }, copy.autoTag);
    };
    const renderPluginName = (plugin) => {
      const title = localizedTitle(plugin);
      return h('span', { className: 'names' },
        h('span', { className: 'plugin-name' }, title),
        title !== plugin.name ? h('code', { className: 'pkg' }, plugin.name) : null);
    };
    const clearSearch = () => { setQuery(''); searchRef.current?.focus?.(); };
    const empty = needle.length > 0 && visibleCount === 0;
    const renderTarget = (target, index) => {
      const rawStatus = target.status ?? 'pending';
      const busyRetry = retrying.has(target.key) || rawStatus === 'syncing';
      const status = busyRetry ? 'syncing' : rawStatus;
      const dataState = status === 'synced' ? 'synced' : status === 'pending' || status === 'syncing' ? 'pending' : status;
      const excluded = Array.isArray(target.autoExcluded) ? target.autoExcluded : [];
      const counts = target.counts ?? {};
      const attention = rawStatus === 'syncing' ? [] : (Array.isArray(target.attention) ? target.attention : []);
      const incompatible = Array.isArray(target.autoIncompatible) ? target.autoIncompatible : [];
      const open = openExclusions[target.key] === true;
      const panelId = `ds-excl-${String(index)}`;
      const hostLabel = `${target.hostName ?? target.hostId} · ${target.profileId}`;
      const cardClass = `remote-card${busyRetry ? ' is-syncing' : ''}${justSynced[target.key] ? ' just-synced' : ''}${focusHost === target.hostId ? ' focused' : ''}`;
      const statusText = busyRetry ? copy.syncing : statusLabel(rawStatus);
      const issueNodes = [];
      for (const [issueIndex, item] of attention.entries()) {
        issueNodes.push(h('p', { className: 'sync-issue', key: `attention:${issueIndex}` }, `${copy.scopes[item.scope] ?? item.scope} · ${reasonText(item.reason)}`));
      }
      for (const item of incompatible) {
        issueNodes.push(h('p', { className: 'sync-issue', key: `incompatible:${item.name}` }, `${item.name}@${item.version} · ${copy.incompatibleTag}`));
      }
      const exclusionNodes = excluded.length === 0
        ? h('p', { className: 'exclusion-empty' }, copy.noExcluded)
        : h('ul', { className: 'exclusion-list', title: copy.autoExcludedHint }, excluded.map((item, itemIndex) => h('li', { key: `${item.scope}:${item.target}:${item.field}:${itemIndex}` },
          `${copy.scopes[item.scope] ?? item.scope} · ${item.target ?? ''}${item.field ? ` · ${item.field}` : ''} · ${reasonText(item.reason)}`)));
      return h('article', {
        className: cardClass, key: target.key, 'data-state': dataState,
        'data-sync-target': target.key, 'data-sync-status': status,
        'data-sync-focused': focusHost === target.hostId ? 'true' : 'false',
        'aria-label': `${hostLabel} ${copy.targets}`, 'aria-busy': busyRetry ? 'true' : 'false',
      },
        h('header', { className: 'card-head' },
          h('div', { className: 'remote-id' },
            h('span', { className: 'remote-glyph', 'aria-hidden': 'true' }, markup(React, ICON[index % 2 === 0 ? 'globe' : 'server'])),
            h('div', null,
              h('h3', null, hostLabel),
              h('div', { className: `last-sync${justSynced[target.key] ? ' time-refresh' : ''}` },
                copy.lastSyncPrefix,
                h('time', { dateTime: target.lastSyncAt ?? undefined }, formatSyncTime(target.lastSyncAt, copy))))),
          h('span', { className: 'status-pill', role: 'status', 'aria-live': 'polite', 'aria-label': statusText },
            h('span', { className: 'pill-dot', 'aria-hidden': 'true' }),
            h('span', { className: 'pill-copy', 'aria-hidden': 'true' }, h('span', { className: 'pill-word' }, statusText)))),
        h('div', { className: 'card-foot' },
          h('div', { className: 'metrics', 'aria-label': copy.targets },
            h('span', { className: 'metric' }, h('span', { className: 'metric-label' }, copy.pluginMetric), h('span', { className: 'metric-value' }, String(counts.plugins ?? 0))),
            h('span', { className: 'metric' }, h('span', { className: 'metric-label' }, copy.configMetric), h('span', { className: 'metric-value' }, String(counts.config ?? 0))),
            h('span', { className: 'metric' }, h('span', { className: 'metric-label' }, copy.preferenceMetric), h('span', { className: 'metric-value' }, String(counts.preferences ?? 0)))),
          h('button', { type: 'button', className: `retry${busyRetry ? ' is-busy' : ''}`, disabled: busyRetry, onClick: () => void retryTarget(target) },
            markup(React, ICON.retry),
            h('span', { className: 'retry-label' }, busyRetry ? copy.syncing : copy.retry))),
        issueNodes.length ? h('div', { className: 'sync-issues' }, issueNodes) : null,
        h('div', { className: 'sync-note' }, markup(React, ICON.shield), h('p', null, copy.loginHint)),
        h('div', { className: `exclusions details${open ? ' open' : ''}` },
          h('button', {
            className: 'details-toggle', type: 'button', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': panelId,
            onClick: () => setOpenExclusions((current) => ({ ...current, [target.key]: !current[target.key] })),
          }, h('span', null, copy.autoExcluded(excluded.length)), markup(React, ICON.chevron)),
          h('div', { className: 'details-panel', id: panelId, inert: open ? undefined : true, 'aria-hidden': open ? undefined : 'true' },
            h('div', { className: 'details-inner' }, exclusionNodes))));
    };
    const lockedGroup = h('div', { className: 'locked-group', role: 'group', 'aria-label': copy.lockedGroupLabel, 'data-sync-locked': '' },
      locked.map((plugin) => h('div', { className: 'row-wrap', key: plugin.name },
        h('div', { className: 'row-clip' },
          h('div', { className: 'plugin-row locked', 'data-sync-plugin': plugin.name },
            h('label', { className: 'check-hit' },
              h('input', {
                type: 'checkbox', checked: true, disabled: true, readOnly: true,
                'aria-label': `${plugin.name} ${plugin.platformOnly === 'desktop' ? copy.desktopOnly : copy.webOnly}`,
              }),
              h('span', { className: 'check', 'aria-hidden': 'true' }, markup(React, ICON.check))),
            renderPluginName(plugin),
            h('span', { className: 'side' },
              h('span', { className: 'tag tag-lock' }, markup(React, ICON.lock), copy.locked),
              h('span', { className: `tag tag-scope ${plugin.platformOnly === 'web' ? 'tag-web' : 'tag-desk'}` },
                plugin.platformOnly === 'web' ? copy.webOnly : copy.desktopOnly)))))));
    const searchNode = h('div', { className: `search-wrap${needle.length > 0 ? ' has-query' : ''}` },
      h('label', { className: 'sr-only', htmlFor: 'dsPluginSearch' }, copy.searchLabel),
      h('div', { className: 'search-box' },
        markup(React, ICON.search),
        h('input', {
          id: 'dsPluginSearch', ref: searchRef, type: 'search', placeholder: copy.search,
          autoComplete: 'off', autoCapitalize: 'off', spellCheck: false, enterKeyHint: 'search',
          value: query, 'aria-label': copy.search,
          onChange: (event) => setQuery(event.target.value),
          onKeyDown: (event) => { if (event.key === 'Escape' && query) { event.preventDefault(); setQuery(''); } },
        }),
        h('span', { className: 'search-hint', 'aria-live': 'polite' }, needle.length > 0 ? copy.searchCount(visibleCount, allNormal.length) : copy.totalCount(allNormal.length)),
        h('button', { className: 'clear-search', type: 'button', 'aria-label': copy.clearSearch, onClick: clearSearch }, markup(React, ICON.clear))));
    const pluginRows = allNormal.map((plugin) => {
      const hit = matches(plugin);
      const saving = saveStates[plugin.name];
      const rowClass = `plugin-row${plugin.checked ? ' is-excluded' : ''}${saving === 'saving' ? ' is-saving' : ''}${saving === 'saved' ? ' is-saved' : ''}`;
      return h('div', { className: `row-wrap${hit ? '' : ' is-filtered'}`, key: plugin.name, role: 'listitem', 'aria-hidden': hit ? undefined : 'true' },
        h('div', { className: 'row-clip' },
          h('label', {
            className: rowClass, 'data-sync-plugin': plugin.name, 'data-sync-checked': plugin.checked ? 'true' : 'false',
            'data-sync-filtered': hit ? 'false' : 'true', 'aria-busy': saving === 'saving' ? 'true' : undefined,
          },
            h('input', {
              type: 'checkbox', checked: plugin.checked === true, tabIndex: hit ? 0 : -1,
              'aria-label': `${copy.whitelist}: ${plugin.name}`,
              onChange: (event) => void togglePlugin(plugin, event.target.checked),
            }),
            h('span', { className: 'check', 'aria-hidden': 'true' }, markup(React, ICON.check)),
            renderPluginName(plugin),
            h('span', { className: 'side' },
              h('span', { className: 'save-state', 'aria-hidden': 'true' },
                h('span', { className: 'save-spinner' }), markup(React, ICON.saveCheck),
                h('span', { className: 'save-text' }, saving === 'saving' ? copy.saving : saving === 'saved' ? copy.saved : '')),
              tagFor(plugin)))));
    });
    const emptyNode = h('div', { className: `empty-state${empty ? ' show' : ''}`, 'aria-hidden': empty ? undefined : 'true', inert: empty ? undefined : true },
      h('div', { className: 'empty-inner' },
        h('div', { className: 'empty-content' },
          h('span', { className: 'empty-icon', 'aria-hidden': 'true' }, markup(React, ICON.empty)),
          h('p', { className: 'empty-title' }, copy.emptyTitle),
          h('p', { className: 'empty-desc' }, copy.emptyDesc(allNormal.length)),
          h('button', { className: 'empty-clear', type: 'button', onClick: clearSearch }, copy.clearSearch))));
    const listNode = h('div', { className: `list-shell${atEnd ? ' at-end' : ''}${empty ? ' is-empty' : ''}` },
      h('div', {
        className: 'plugin-list', ref: listRef, role: 'list', 'aria-label': copy.listLabel,
        'data-sync-whitelist': '', onScroll: updateScrollFade,
      }, pluginRows),
      emptyNode);
    const panelNode = h('section', { className: 'panel', 'aria-labelledby': 'ds-policy-title' },
      h('div', { className: 'title-row' },
        h('h2', { id: 'ds-policy-title' }, copy.whitelist),
        h('span', { className: 'excluded-badge', title: copy.excludedTitle },
          copy.excludedPrefix, h('span', { className: 'count-num' }, String(excludedCount)), copy.excludedSuffix)),
      h('p', { className: 'section-desc' }, copy.whitelistHint),
      lockedGroup, searchNode, listNode);
    const remoteNode = h('section', { className: 'remote-section', 'aria-labelledby': 'ds-remote-title' },
      h('div', { className: 'remote-heading' },
        h('h2', { id: 'ds-remote-title' }, copy.targets),
        h('span', null, copy.remoteCount(targets.length))),
      targets.length === 0 ? h('p', { className: 'no-targets' }, copy.noTargets) : h('div', { className: 'remote-grid' }, targets.map(renderTarget)));
    const toastNode = h('div', { className: `toast${toast ? ' show' : ''}`, role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
      h('span', { className: 'toast-icon', 'aria-hidden': 'true' }, markup(React, ICON.toastCheck)),
      h('span', { className: 'toast-text' }, toast?.message ?? ''));
    return h('div', { className: 'desktop-sync-page', 'data-desktop-sync-page': '', ref: rootRef },
      h('style', null, DESKTOP_SYNC_CSS),
      h('main', { className: 'shell' },
        renderHeader(),
        panelNode,
        remoteNode,
        error ? h('p', { className: 'inline-error', role: 'status' }, error) : null),
      toastNode);
  }
  const rememberHost = (hostId) => {
    pendingFocusHostId = typeof hostId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/u.test(hostId) ? hostId : null;
  };
  return { DesktopSyncPage, rememberHost, label: () => desktopSyncText(document).nav };
}

/**
 * Opens the settings shell at one section without registering in the
 * single-occupant `settings.launcher` slot. DSH keeps the live settings store
 * on its `sidebar.settings` slot entry; its `create()` returns the mounted
 * instance whose actions are the same ones the Settings UI uses.
 */
export function openSettingsSection(slots, id = 'desktop-sync') {
  try {
    const entries = typeof slots?.entries === 'function' ? slots.entries('sidebar.settings') : null;
    const store = entries?.[0]?.options?.store;
    const instance = typeof store?.create === 'function' ? store.create() : store;
    const actions = instance?.actions ?? store?.actions;
    if (typeof actions?.openSection === 'function') {
      actions.openSection(id);
      return true;
    }
    if (typeof actions?.open === 'function') {
      actions.open(id);
      return true;
    }
  } catch { /* settings store unavailable: the launcher shortcut is best effort */ }
  return false;
}
