export const script = `
;(()=>{
 const page=document.querySelector(".auto-page")
 if(!page)return
 const field=id=>page.querySelector("#auto-"+id)?.value||""
 function refresh(){
 let count=0
 for(const row of page.querySelectorAll("[data-state]")){
 row.hidden=!!((field("state")&&row.dataset.state!==field("state"))||(field("scope")&&row.dataset.row!==field("scope"))||!(row.dataset.name||"").toLowerCase().includes(field("search").toLowerCase().trim()))
 if(!row.hidden)count++
 }
 const empty=page.querySelector(".auto-empty")
 if(empty)empty.hidden=count>0
 }
 page.addEventListener("input",refresh)
 page.addEventListener("error",event=>{
 if(event.target instanceof HTMLImageElement)event.target.hidden=true
 },true)
 for(const img of page.querySelectorAll("img"))if(img.complete&&!img.naturalWidth)img.hidden=true
 page.addEventListener("submit",event=>{
 if(event.target.matches(".auto-run"))event.target.querySelector("button").disabled=true
 })
 function toggle(button,attr,on){
 button.setAttribute(attr,String(on))
 page.querySelector("#"+button.getAttribute("aria-controls")).hidden=!on
 }
 page.addEventListener("click",event=>{
 const button=event.target.closest(".auto-expand,.auto-tabs button")
 if(!button)return
 if(button.matches(".auto-expand"))toggle(button,"aria-expanded",button.getAttribute("aria-expanded")!=="true")
 else for(const tab of page.querySelectorAll(".auto-tabs button"))toggle(tab,"aria-pressed",tab===button)
 })
 if(page.dataset.runProgress){
 const url=location.href
 let since=Date.now()
 function tick(){
 const delta=Math.floor((Date.now()-since)/1000)
 for(const clock of page.querySelectorAll("[data-seconds]"))clock.textContent=(Number(clock.dataset.seconds)+delta)+"s"
 }
 async function poll(){
 if(!page.isConnected||!page.dataset.runProgress)return
 if(!document.hidden)try{
 const response=await fetch(url,{cache:"no-store"})
 if(response.ok&&page.isConnected){
 const next=new DOMParser().parseFromString(await response.text(),"text/html").querySelector(".auto-page")
 if(page.isConnected&&next&&next.dataset.runProgress!==page.dataset.runProgress){
 const receipt=page.querySelector(".auto-receipt")
 const updated=next.querySelector(".auto-receipt")
 if(!receipt||!updated)return location.replace(url)
 const focused=receipt.contains(document.activeElement)?document.activeElement.getAttribute("aria-controls"):null
 const meta=!receipt.querySelector("#auto-meta").hidden
 const log=!receipt.querySelector("#auto-log").hidden
 updated.querySelector("details").open=receipt.querySelector("details").open
 receipt.replaceWith(updated)
 page.dataset.runProgress=next.dataset.runProgress
 if(meta)toggle(updated.querySelector(".auto-expand"),"aria-expanded",true)
 if(log)updated.querySelector('[aria-controls="auto-log"]').click()
 if(focused)updated.querySelector('[aria-controls="'+focused+'"]')?.focus({preventScroll:true})
 since=Date.now()
 tick()
 }
 }
 }catch{}
 if(page.dataset.runProgress)setTimeout(poll,2000)
 }
 function count(){
 if(!page.isConnected||!page.dataset.runProgress)return
 tick()
 setTimeout(count,1000)
 }
 count()
 setTimeout(poll,1500)
 }
 const form=page.querySelector(".auto-prompt")
 if(form){
 const zone=form.elements.namedItem("timeZone")
 zone.value ||= Intl.DateTimeFormat().resolvedOptions().timeZone
 const textarea=form.querySelector("textarea")
 textarea.addEventListener("keydown",event=>{
 if(event.key==="Enter"&&!event.shiftKey&&!event.isComposing){event.preventDefault();if(!form.querySelector("button").disabled)form.requestSubmit()}
 })
 form.addEventListener("submit",()=>{const b=form.querySelector("button");b.disabled=true;b.textContent="Thinking…"})
 }
})()
`

export const css = `
.wsnav-m:has(+ .auto-page .auto-receipt){display:none}
.auto-page .auto-crumb,.auto-crumb a,.auto-info,.auto-expand,.auto-tabs,.auto-event{display:flex;align-items:center;gap:8px}
.auto-page .auto-crumb{color:var(--muted);font-size:14px;margin:0 0 18px;flex-wrap:wrap}
.auto-crumb a{color:inherit;text-decoration:none;min-height:32px}
.auto-crumb a:hover,.auto-expand:hover{text-decoration:underline}
.auto-crumb .icon{flex:none}
.auto-receipt h1{font:var(--openbelt-type-h2);letter-spacing:var(--openbelt-tracking-h2);margin:0}
.auto-page .auto-spinner{width:15px;height:15px;flex:none;border:2px solid var(--line);border-top-color:var(--muted);border-right-color:var(--muted);border-radius:50%;corner-shape:round;animation:auto-turn 1s linear infinite}
@keyframes auto-turn{to{transform:rotate(360deg)}}
.auto-info,.auto-tabs,.auto-event{font-size:14px}
.auto-info{margin:8px 0 12px;color:var(--muted);flex-wrap:wrap;gap:6px}
.auto-info .running{color:var(--openbelt-color-primary)}
.auto-info button,.auto-tabs button{border:0;background:none;cursor:pointer;color:inherit;padding:6px 0;font:inherit}
.auto-expand{margin-left:8px;gap:4px}
.auto-expand[aria-expanded=true] .icon{transform:rotate(180deg)}
.auto-tabs{gap:22px;border-bottom:1px solid var(--line);margin:12px 0 16px;color:var(--muted)}
.auto-tabs button{padding:12px 0;border-bottom:2px solid transparent;font-weight:530}
.auto-tabs button[aria-pressed=true]{border-color:currentColor;color:var(--openbelt-color-primary)}
.auto-event{align-items:flex-start;position:relative;gap:12px;padding:12px 16px;line-height:20px}
.auto-event>.icon,.auto-event>.auto-spinner{margin-top:2px;color:var(--muted);flex:none}
.auto-event:has(+.auto-event):after{content:"";position:absolute;top:35px;bottom:-8px;left:24px;width:1px;background:var(--line)}
.auto-event>div{flex:1;min-width:0;font-weight:520}
.auto-event small{display:block;color:var(--muted);font-size:13px;font-weight:400}
.auto-event>small,.auto-info [data-seconds]{font-variant-numeric:tabular-nums;white-space:nowrap}
.auto-event+.auto-row,.auto-event+p{border-top:1px solid var(--line)}
.auto-receipt details{margin-top:16px}
@media(max-width:700px){.auto-receipt h1{font-size:27px}.auto-info{font-size:13px}.auto-page .auto-crumb{margin-bottom:12px;gap:5px}}

.auto-page{--line:var(--openbelt-color-border);--muted:var(--openbelt-color-muted);max-width:980px;overflow-wrap:anywhere;min-width:0}
.auto-page [hidden]{display:none!important}
.auto-page.auto-detail{max-width:680px}
.auto-page .auto-tools,.auto-page .auto-title,.auto-page .auto-row,.auto-page .auto-buttons,.auto-page .auto-pair,.auto-page summary{display:flex;align-items:center;gap:12px}
.auto-page .auto-tools{justify-content:space-between;margin:18px 0 14px}
.auto-page .auto-tools .find{width:300px;min-width:0}
.auto-page .auto-tools .input{height:38px;max-width:100%;min-width:0;text-overflow:ellipsis}
.auto-page .auto-tools .select:first-child{min-width:0;max-width:55%}
.auto-page .auto-tools select{width:100%}
.auto-page .auto-tools .select:last-child{flex:none}
.auto-page .auto-list{border:1px solid var(--line);border-radius:14px;overflow:hidden}
.auto-page .auto-list:not(:has(> :not([hidden]))){display:none}
.auto-page .auto-row{min-height:76px;padding:14px 16px;color:inherit;text-align:left;text-decoration:none}
.auto-page .auto-row:not([hidden])~.auto-row,.auto-page .auto-pair:not(:first-child){border-top:1px solid var(--line)}
.auto-page .auto-row:hover,.auto-page summary:hover{background:var(--openbelt-color-surface)}
.auto-page .auto-mark{display:grid;place-items:center;width:40px;height:40px;border-radius:11px;flex:none;color:var(--muted);background:color-mix(in srgb,currentColor 10%,transparent)}
.auto-page .auto-list p{overflow-wrap:anywhere}
.auto-page .auto-mark.threshold{color:var(--openbelt-color-art-blue)}
.auto-page .auto-mark svg{width:22px;height:22px}
.auto-page .auto-main,.auto-page .auto-title h2{flex:1;min-width:0}
.auto-page .auto-main b,.auto-page .auto-last,.auto-page .auto-row small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.auto-page .auto-main b{font-size:15px;font-weight:560}
.auto-page .auto-row small,.auto-page .auto-back,.auto-page .auto-sub,.auto-page .auto-pair span{color:var(--muted);font:var(--openbelt-type-body-sm)}
.auto-page .auto-row small{margin-top:3px}
.auto-page .auto-row .auto-mobile{display:none}
.auto-page .auto-last{width:29%;font-size:14px}
.auto-page .auto-status,.auto-page .auto-back,.auto-page .auto-job{display:inline-flex;align-items:center;gap:6px;text-decoration:none}
.auto-page .auto-status{font-size:13px;color:var(--muted);text-transform:capitalize;flex:none}
.auto-page .auto-row .auto-status{min-width:98px}
.auto-page .auto-status.active,.auto-page .auto-status.complete{color:var(--openbelt-color-success)}
.auto-page .auto-status.failed{color:var(--openbelt-color-error)}
.auto-page .auto-status svg,.auto-page .auto-row>.icon,.auto-page .auto-job .icon{width:16px;height:16px;flex:none}
.auto-page .auto-row>.icon,.auto-page summary .icon{color:var(--muted)}
.auto-page .auto-row img{width:58px;height:40px;border-radius:7px;object-fit:cover;border:1px solid var(--line)}
.auto-page .auto-empty{padding:28px 10px;text-align:center;color:var(--muted)}
.auto-page .auto-back{margin:0 0 20px;min-height:32px}
.auto-page .auto-title h2{font:var(--openbelt-type-h4);letter-spacing:var(--openbelt-tracking-h4)}
.auto-page .auto-title{margin-bottom:10px}
.auto-page .auto-buttons{margin:12px 0 16px;gap:8px;flex-wrap:wrap}
.auto-page .auto-buttons .btn{height:36px;font-size:14px}
.auto-page .auto-sub{margin-bottom:14px}
.auto-page .auto-job{font-weight:550;margin-bottom:8px;color:inherit}
.auto-page .auto-pair{padding:12px 16px;justify-content:space-between;flex-wrap:wrap;font-size:14px}
.auto-page .auto-pair b{margin-left:auto;text-align:right;max-width:100%;font-weight:550}
.auto-page summary{font-size:14px;font-weight:550;padding:14px;cursor:pointer;list-style:none}
.auto-page summary::-webkit-details-marker{display:none}
.auto-page summary .icon:last-child{margin-left:auto}
.auto-page details[open] summary .icon:last-child{transform:rotate(180deg)}
.auto-page .auto-list p,.auto-page .auto-message{font-size:14px;line-height:1.55;white-space:pre-wrap;margin:0;padding:14px 16px}
.auto-page .auto-retry{padding:0 14px 14px}
.auto-page h3{font:var(--openbelt-type-h5);margin:20px 0 12px}
.auto-page .auto-tools h3{margin:0}
.auto-page .auto-list+.auto-list,.auto-page .auto-list+p,.auto-page .auto-prompt{margin-top:16px}
.auto-page .auto-message{margin:18px 0 18px auto;max-width:85%;background:var(--openbelt-color-subtle);border-radius:16px}
.auto-page .auto-prompt{border:1px solid var(--openbelt-color-border-strong);padding:14px;border-radius:18px;display:grid;gap:8px}
.auto-page .auto-prompt textarea{background:transparent;color:inherit;border:0;font:inherit;font-size:16px;resize:vertical;min-width:0}
.auto-page .auto-prompt .btn{justify-self:end}
@media(max-width:1040px){.auto-page .auto-last{display:none}.auto-page .auto-row .auto-mobile{display:block}}
@media(max-width:700px){
.auto-page .auto-tools{gap:8px;margin:14px 0 12px}
.auto-page .auto-tools .input{font-size:13px}
.auto-page .auto-row{padding:12px 10px;min-height:66px;gap:8px}
.auto-page .auto-row .auto-status{font-size:12px;min-width:auto;gap:4px}
.auto-page .auto-mark{width:34px;height:34px}
.auto-page .auto-row img{width:40px;height:34px}
.auto-page .auto-main b{font-size:14px}
.auto-page .auto-row small{font-size:12px}
.auto-page .auto-title h2{font-size:21px}
.auto-page .auto-row .auto-status.complete{font-size:0;gap:0}
.auto-page .auto-pair{padding:12px 10px;gap:6px}
}
`
