export const COLLECTION_CSS = `
.folderArt{display:block;position:relative;width:89px;aspect-ratio:1.24;flex:none;isolation:isolate;container-type:inline-size;pointer-events:none;filter:drop-shadow(0 2px 1.5px rgb(0 0 0 / .11))}
.folderArt *,.folderArt *:before{corner-shape:round}
.folderBack,.folderFront{position:absolute;left:3%;right:3%;bottom:5%;border-radius:11cqw}
.folderBack{height:74%;border-top-left-radius:0;background:color-mix(in srgb,var(--tint) 84%,#473b3c);box-shadow:inset 0 1px 1px #fffa}
.folderBack:before{content:'';position:absolute;left:0;top:-16%;width:46%;height:40%;background:inherit;box-shadow:inset 0 1px 1px #fff7;border-radius:10cqw 11cqw 0 0}
.folderFront{display:grid;place-items:center;height:61%;background:linear-gradient(174deg,#ffffff60,#ffffff05),var(--tint);box-shadow:inset 0 1px 1px #fff9,inset 0 -1px 1px #0001,0 -1px 2px #0002;color:color-mix(in srgb,var(--tint) 40%,#121110);transform-origin:bottom;transition:transform .24s}
.folderFront svg{width:32%;height:auto;stroke-width:1.85}
.print{position:absolute;left:11%;bottom:9%;width:78%;aspect-ratio:1.55;background:white;border:2.5cqw solid white;border-radius:6cqw;box-shadow:0 0 0 .6px #14120a22,0 1px 4px #0002;opacity:0;transform:translateY(0) scale(.83);transition:opacity 90ms 100ms,transform .24s cubic-bezier(.2,.7,.25,1);overflow:hidden}
.print img{display:block;width:100%;height:100%;object-fit:cover;object-position:center top}
@media(hover:hover) and (pointer:fine){
 .co-link:hover .print{opacity:1;transform:translate(calc(var(--k)*11%),calc(-24% + var(--k)*3%)) rotate(calc(var(--k)*8deg));transition:opacity .08s var(--delay),transform .28s cubic-bezier(.16,.85,.24,1) var(--delay)}
 .co-link:hover .folderArt:has(.print) .folderFront{transform:perspective(160px) rotateX(-26deg) scaleY(.9)}
}
.co-shelf{margin:18px 0 26px}
.co-cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px 18px}
.co-list{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0 28px}
.co-link,.co-entry,.co-sub,.co-back,.co-actions,.co-detail h1,#co-fold,.co-option,.co-identity{display:flex;align-items:center;gap:10px}
.co-link,.co-back,.co-tabs a{color:inherit;text-decoration:none}
.co-link{min-width:0;flex:1}
.co-link:not(.co-card){min-height:72px}
.co-link:not(.co-card):hover b{text-decoration:underline}
.co-link:not(.co-card) .folderArt,.co-option .folderArt{width:44px}
.co-card{corner-shape:round}
.co-card{background:light-dark(white,var(--openbelt-color-surface));border:1px solid light-dark(#e9e7e1,var(--openbelt-color-border));border-radius:14px;gap:12px;padding:10px 14px 10px 12px;box-shadow:0 1px 3px #27211405;transition:transform .18s,box-shadow .18s,border-color .18s}
.co-card:nth-child(n+5){display:none}
.co-card .folderArt{width:48px}
.co-card:is(:hover,.co-over){border-color:var(--openbelt-color-border-strong);box-shadow:0 2px 9px #0e163711;transform:translateY(-2px)}
.co-card.co-over{outline:2px solid var(--openbelt-color-accent)}
.co-card>svg{margin-left:auto;color:var(--openbelt-color-muted);opacity:.45;width:14px;height:14px;flex:none}
.co-label{min-width:0;display:grid;gap:4px;overflow-wrap:anywhere}
.co-card .co-label{gap:2px}
.co-label b{font:550 14px/1.2 var(--openbelt-font-body);letter-spacing:-.025em}
.co-card b{font:580 14.5px/1.2 var(--openbelt-font-body);letter-spacing:-.02em;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden}
.co-label small,.co-sub small{font:var(--openbelt-type-body-sm);color:var(--openbelt-color-muted);letter-spacing:normal}
.co-card small{font-size:12px;line-height:1.3}
.co-sub{justify-content:space-between;margin:0 0 14px}
.co-sub h2,.co-sheet h2{font:var(--openbelt-type-h4);letter-spacing:var(--openbelt-tracking-h4);margin:0}
.co-sub h2 small{margin-left:8px;vertical-align:middle}
#co-fold{font:inherit;letter-spacing:inherit;color:inherit;gap:8px}
#co-fold svg{color:var(--openbelt-color-muted)}
#co-fold[aria-expanded=false] svg{transform:rotate(-90deg)}
.co-shelf .co-sub{margin-bottom:9px}
.co-shelf .co-sub h2{font:600 14px/1.2 var(--openbelt-font-body);letter-spacing:-.01em}
.co-shelf .co-sub a{margin-right:-10px;color:var(--openbelt-color-muted);font-size:13px}
.co-shelf .co-sub a:hover{color:var(--openbelt-color-primary)}
.library-mobile,.co-tabs a.library-mobile{display:none}
.co-bar{margin-top:22px;margin-bottom:14px;gap:2px;flex-wrap:wrap}
.co-tabs{display:flex;align-items:center;gap:18px;font:500 14.5px/1 var(--openbelt-font-body);letter-spacing:-.015em;color:var(--openbelt-color-muted);margin-right:auto}
.co-tabs a{display:flex;align-items:center;padding:6px 0;transition:color var(--openbelt-duration) var(--openbelt-ease)}
.co-tabs a:hover{color:var(--openbelt-color-primary)}
.co-tabs [aria-current]{color:var(--openbelt-color-primary);font-weight:620}
.co-bar .library-filter #scope-btn{min-width:0;gap:6px;color:var(--openbelt-color-muted)}
.co-bar #co-select{gap:6px;margin-right:-8px;color:var(--openbelt-color-muted)}
.co-bar :is(.library-filter #scope-btn,#co-select):is(:hover,[aria-expanded=true]){color:var(--openbelt-color-primary)}
.co-vdiv{width:1px;height:14px;background:var(--openbelt-color-border);margin:0 4px;flex:none}
.co-bar:has(> .btn-primary:not([hidden])){gap:8px}
.co-bar:has(> .btn-primary:not([hidden])) :is(.co-tabs,.library-filter,.co-vdiv,#co-select .icon){display:none}
.co-bar:has(> .btn-primary:not([hidden])) #co-select{margin-right:0;color:var(--openbelt-color-primary)}
.co-bar > .btn-primary{gap:6px}
.co-sel-status{margin-right:auto;font:620 15px/1 var(--openbelt-font-body);letter-spacing:-.015em;color:var(--openbelt-color-primary);font-variant-numeric:tabular-nums;white-space:nowrap}
.co-sel-status.is-empty{color:var(--openbelt-color-muted);font-weight:500}
.co-back{font:var(--openbelt-type-label);color:var(--openbelt-color-muted);margin:0 0 16px;min-height:32px;width:fit-content}
.co-entry{border-bottom:1px solid var(--openbelt-color-border)}
.co-sheet.co-order[open]{overflow:hidden;max-height:min(780px,91dvh)}
.co-order .co-order-list{flex:0 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;overflow-anchor:none}
.co-order-row{display:flex;gap:6px;align-items:center;height:60px;border-bottom:1px solid var(--openbelt-color-border);position:relative}
.co-order-row .folderArt{width:40px;margin-right:6px}
.co-order-row b{font-weight:550;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-right:auto}
.co-grip{display:grid;place-items:center;width:34px;align-self:stretch;cursor:grab;color:var(--openbelt-color-muted);touch-action:none;user-select:none;flex:none}
.co-grip:hover{color:var(--openbelt-color-primary)}
.co-dragging .co-order-row:not(.co-lift){transition:transform var(--openbelt-duration) var(--openbelt-ease)}
.co-order-row.co-lift{background:var(--openbelt-color-subtle);box-shadow:0 3px 10px #0002;z-index:1;border-radius:var(--openbelt-radius-md);clip-path:var(--openbelt-squircle-md)}
.co-lift .co-grip{cursor:grabbing}
.co-order [role=status]{position:absolute;clip-path:inset(100%);width:1px;height:1px;overflow:hidden}
[data-move="-1"] svg{transform:rotate(180deg)}
[data-pin-collection][aria-pressed=true] svg{fill:currentColor}
.co-group{margin-top:32px}
.co-heading .find{width:240px}
.library-head.co-detail{gap:8px;margin-bottom:24px}
.co-title,.co-tools{display:flex;align-items:center;gap:8px;min-width:0}
.co-title{position:relative;margin-right:auto}
#co-more{display:flex;align-items:center;gap:9px;max-width:100%;text-align:left;overflow-wrap:anywhere;font:inherit;letter-spacing:inherit;color:inherit;background:none;border:0;padding:0;min-height:44px;cursor:pointer;border-radius:12px}
#co-more>.icon{width:18px;height:18px;flex:none;color:var(--openbelt-color-muted)}
.co-badge{display:none;position:absolute;bottom:-8%;right:-10%}
.co-badge .icon{width:52cqw;height:52cqw;fill:#ffbe26;stroke:var(--openbelt-color-neutral);stroke-width:2}
.co-title:has([aria-pressed=true]) .co-badge{display:flex}
.co-title h1{min-width:0;overflow-wrap:anywhere;margin:0}
.library-head .find>.icon{left:13px;width:17px;height:17px}
.library-head .find #co-search{width:100%;height:36px;padding:0 12px 0 38px}
.co-tools .btn{height:36px}
#co-more[aria-expanded=true]{background:var(--openbelt-color-subtle)}
#co-menu{position:absolute;left:0;top:calc(100% + 6px);z-index:10;min-width:204px;padding:5px;border-radius:14px}
#co-menu .menu-item{height:36px}
.co-detail .folderArt{width:54px}
.co-detail .btn{flex:none}
.co-empty{margin-top:30px}
.co-empty .btn{margin-top:18px}
.co-empty .tiles>i:nth-child(1){background:light-dark(var(--openbelt-color-surface),color-mix(in srgb,var(--openbelt-color-surface),var(--openbelt-color-subtle) 35%))}
.co-empty .tiles>i:nth-child(2){border-color:light-dark(var(--openbelt-color-border),color-mix(in srgb,var(--openbelt-color-border),var(--openbelt-color-border-strong) 30%))}
.co-empty .tiles>i:nth-child(3){background:light-dark(var(--openbelt-color-neutral),var(--openbelt-color-sidebar-selected));box-shadow:0 3px 7px light-dark(transparent,rgb(0 0 0 / 14%))}
.co-selecting .cover:after{content:"";position:absolute;top:12px;right:12px;z-index:4;background:var(--openbelt-color-neutral);border:1px solid var(--openbelt-color-border-strong);border-radius:50%;corner-shape:round;width:24px;height:24px;display:grid;place-items:center}
.co-selecting .co-chosen .cover:after{content:"✓";background:var(--openbelt-color-accent);color:white}
.co-chosen .panel{outline:3px solid var(--openbelt-color-accent)}
body:has(.co-sheet[open]){overflow:hidden}
.co-sheet[open]{display:flex;flex-direction:column;gap:18px;width:min(440px,100%);max-height:92dvh;overscroll-behavior:contain}
.co-sheet>*{flex:none}
.co-sheet h2,.co-actions [data-create],.co-actions [data-delete-collection]{margin-right:auto}
.co-actions{justify-content:flex-end;gap:8px}
.co-sheet .co-actions:last-child{position:sticky;bottom:calc(-1 * var(--openbelt-space-lg));background:var(--openbelt-color-neutral);padding:12px 0 var(--openbelt-space-lg);margin:-10px 0 calc(-1 * var(--openbelt-space-lg));z-index:2}
.co-sheet fieldset{padding:0;margin:0;border:0;min-width:0}
.co-sheet legend,.co-identity label{font:var(--openbelt-type-label);color:var(--openbelt-color-muted);padding:0;margin:0 0 6px}
.co-sheet .find,.co-sheet .input{width:100%}
.co-identity label{flex:1;min-width:0;margin:0}
.co-identity input{margin-top:6px}
#co-preview .folderArt{width:68px}
.co-swatches,.co-icons{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:4px}
.co-icons{margin-top:10px;max-height:128px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
.co-icons button,.co-swatches button{display:grid;place-items:center;height:40px;border-radius:var(--openbelt-radius-md);clip-path:var(--openbelt-squircle-md)}
.co-icons .icon{width:18px;height:18px}
.co-icons button:hover,.co-icons button[aria-pressed=true]{background:var(--openbelt-color-subtle)}
.co-icons button[aria-pressed=true]{box-shadow:inset 0 0 0 1.5px currentColor}
.co-swatches button{clip-path:none;background:var(--paint);width:27px;height:27px;border-radius:50%;corner-shape:round;margin:5px auto;color:white}
.co-swatches button[aria-pressed=true]{outline:2px solid var(--openbelt-color-primary);outline-offset:2px}
.co-swatches button[aria-pressed=false] svg{opacity:0}
.co-sheet summary{display:flex;justify-content:space-between;align-items:center;cursor:pointer;font:var(--openbelt-type-label);padding:14px 0;border-block:1px solid var(--openbelt-color-border)}
.co-sheet details[open] summary svg{transform:rotate(180deg)}
.co-sheet details[open] .co-picker{margin-top:10px}
.co-picker .co-options{margin-top:8px;max-height:32dvh}
.co-options{flex:auto;max-height:42dvh;min-height:50px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
.co-option{cursor:pointer;border-radius:var(--openbelt-radius-md);padding:6px 12px;min-height:44px;overflow-wrap:anywhere;font:var(--openbelt-type-body-md)}
.co-sheet:has(.co-add-picker){height:min(740px,90dvh);overflow:hidden}
.co-sheet .co-add-picker{display:flex;flex-direction:column;flex:auto;min-height:0}
.co-add-picker .find,.co-add-picker .co-actions{flex:none}
.co-add-picker .co-actions{justify-content:space-between;min-height:42px;font:var(--openbelt-type-label);color:var(--openbelt-color-muted)}
.co-add-picker [data-review]{color:var(--openbelt-color-accent)}
.co-add-picker .co-options{max-height:none;margin:0}
.co-add-picker .co-option{min-height:56px;padding-inline:4px}
.co-add-picker .co-option>img{width:54px;aspect-ratio:1.51;object-fit:cover;border-radius:8px}
.co-add-picker .app-tile{--size:36px;margin-inline:9px}
.co-add-picker .co-option input{accent-color:var(--openbelt-color-accent)}
.co-sheet:has(.co-add-picker) .co-actions:last-child [data-close]{display:none}
.co-sheet:has(.co-add-picker) [data-submit]{width:100%}
.co-option:hover{background:var(--openbelt-color-subtle)}
.co-option input{margin-left:auto;width:19px;height:19px;flex:none;accent-color:var(--openbelt-color-primary)}
.co-sheet [data-delete-collection],.co-sheet .error{color:var(--openbelt-color-danger)}
@media(max-width:1020px){
 .co-cards{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:960px){
 .co-list{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:850px){
 .co-detail{flex-wrap:wrap}
 .co-tools{flex:1 0 100%;justify-content:flex-end;margin-top:6px}
}
@media(max-width:740px){
 .ob-bar .co-back{margin:0;padding-inline:6px;min-height:44px}
 .ob-bar:has(.co-find) .ob-bar-gear{display:none}
 .co-list{grid-template-columns:minmax(0,1fr)}
 .library-head.co-heading{margin-bottom:4px}
 .co-heading + .co-group{margin-top:16px}
 .co-group[hidden] + .co-group{margin-top:0}
 #co-reorder{--btn-border:transparent;padding-inline:8px;margin-right:-8px}
 #co-reorder .icon{display:none}
 .co-group[hidden] + .co-group .co-sub,.co-group #co-count{display:none}
 .co-entry .co-link{min-height:53px}
 .co-entry .co-link .folderArt{width:34px}
 .co-entry .co-label{flex:1;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:10px}
 .co-entry .co-label b{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
 .co-entry .co-label small{white-space:nowrap}
 .co-entry .btn-square{width:40px;height:44px;flex:none}
 .co-entry .btn-square .icon{width:18px;height:18px}
 .co-noun{display:none}
 .co-heading .co-find{display:none}
 .ob-bar .co-find{display:flex;align-items:center;margin:0 0 0 auto;min-height:0}
 .co-find:not(.searching) :is(.find,#library-cancel),.co-find.searching #library-search,.ob-bar-in:has(.co-find.searching) :is(.ob-bar-left,.ob-bar-right){display:none}
 .co-find.searching,.co-find .find{flex:1;min-width:0}
 .co-find #library-cancel{color:var(--openbelt-color-accent)}
 .co-heading.library-head h1{font-size:27px;letter-spacing:-.03em}
 .library-head.co-detail{margin-bottom:16px}
 .co-detail .co-title h1{font-size:24px;line-height:29px;letter-spacing:-.03em}
 .co-detail .folderArt{width:30px}
 .library-head .find>.icon{left:10px}
 .library-head .find #co-search{font-size:16px;padding:0 5px 0 32px}
 .co-card>svg{display:none}
 .co-card{padding:9px 10px;gap:9px;min-height:0;border-radius:12px}
 .co-card .folderArt{width:36px}
 .co-card b{font-size:13px;letter-spacing:-.02em}
 .co-card small{font-size:11.5px}
 .co-cards{gap:8px}
 .co-shelf{margin:10px 0 16px}
 .co-sub{gap:2px;margin-bottom:8px}
 .co-sub h2{font-size:17px}
 .co-shelf .co-sub h2{font-size:13.5px}
 .co-shelf .co-sub a{padding-inline:6px;margin-right:-6px;gap:4px}
 #co-fold{gap:5px}
 .co-vdiv{display:none}
 a[href="/?collections=1"]:has(+ .co-bar),.ob-bar:has(.library-title) :is(.ob-bar-left,.ob-bar-gear){display:none}
 @keyframes library-scroll{from{translate:0 0}to{translate:0 -100%}}
 .ob-bar.tracking-scroll{animation:library-scroll linear both;animation-timeline:scroll(root)}
 .ob-bar:has(.library-title) .ob-bar-in{height:60px;gap:4px}
 .ob-bar .library-title{flex:1;min-width:0;margin:0 0 0 2px;gap:0}
 .co-find .library-mobile,.co-tabs a.library-mobile,#library-select{display:flex}
 :is(.co-find #library-search,.co-bar .library-filter #scope-btn){width:44px;height:44px;background:none;border:none;box-shadow:none;color:var(--openbelt-color-primary)}
 :is(.co-find #library-search,.co-bar .library-filter #scope-btn) .icon{width:21px;height:21px}
 .ob-bar:has(.library-title) [data-palette]{width:40px;height:40px;background:none;border:none;box-shadow:none;color:var(--openbelt-color-primary)}
 .ob-bar:has(.library-title) [data-palette] .icon{width:19px;height:19px}
 .co-bar{margin-top:0;margin-bottom:16px}
 .co-bar:not(:has(> .btn-primary:not([hidden]))) #co-select{display:none}
 .co-bar:not(:has(> .btn-primary:not([hidden]))){border-bottom:1px solid var(--openbelt-color-border)}
 .co-tabs{height:44px;padding:0;gap:clamp(10px,calc(25vw - 70px),22px);border-radius:0;background:none;font-size:14px}
 .co-tabs a{height:100%;padding:0;border-radius:0}
 .co-tabs [aria-current]{background:none;box-shadow:0 2px currentColor}
 .co-sel-status{font-size:14px}
 .co-sheet[open]{gap:14px}
 .co-order-row{gap:1px}
 .co-order-row .folderArt{width:34px;margin-right:9px}
 .co-order-row b{font-size:13px}
 .co-grip{width:32px}
 .co-icons,.co-swatches{gap:2px}
 #co-preview .folderArt{width:62px}
}
@media(max-width:365px){
 #co-menu{right:-20px}
 .library-head .find #co-search{padding-right:0}
 .co-tools{gap:6px}
 .co-card{padding-inline:8px;gap:7px}
 .co-card .folderArt{width:32px}
 .co-sub h2{font-size:16px}
 .co-heading.library-head h1{font-size:24px}
 .launch-actions{gap:4px}
 .launch-actions .btn-primary{padding-inline:8px}
 .co-swatches button{width:23px;height:23px}
}
@media(prefers-reduced-motion:reduce){.print,.folderFront,.co-card,.co-dragging .co-order-row:not(.co-lift){transition:none}}
`
