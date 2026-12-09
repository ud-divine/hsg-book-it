#!/usr/bin/env node
/** Interactive preview page: node docs/library-map-v2/build-preview.mjs (needs eg.svg, og.svg; builds the stack layers itself). */
import fs from 'node:fs';
import path from 'node:path';
import { DIR, FLOORS, FONT, STATUSES, T, demoStatuses, esc, isMain, seatCss } from './lib.mjs';
import { buildStackLayers } from './build-stack.mjs';

const clean = (svg) => svg.replace(/^\s*<\?xml[^>]*\?>\s*/, '').replace(/<!DOCTYPE[^>]*>\s*/i, '').trim();

/** Small 3D-ish desk swatch drawn with the same CSS variables as the map seats. */
function swatch(attrs, hatch = false) {
  const clip = hatch ? '<clipPath id="lg-clip"><path d="M14 2L26 8L14 14L2 8Z"/></clipPath>' : '';
  const lines = hatch ? `<g clip-path="url(#lg-clip)" stroke="${T.seat.hatch}" stroke-width="1"><path d="M0 14L14 0M5 18L23 0M11 20L29 2M17 20L31 6"/></g>` : '';
  return `<svg class="sw3d" viewBox="0 0 28 22" aria-hidden="true">${clip}<g class="seat" ${attrs}><path class="side-a" d="M2 8L14 14V19L2 13Z"/><path class="side-b" d="M26 8L14 14V19L26 13Z"/><path class="top" d="M14 2L26 8L14 14L2 8Z"/>${lines}</g></svg>`;
}

const legend = [
  ...STATUSES.map((s) => `<li>${swatch(s.key === 'none' ? 'data-bookable="true"' : `data-bookable="true" data-status="${s.key}"`)}<span><b>${esc(s.label)}</b><small>${esc(s.hint)}</small></span></li>`),
  `<li>${swatch('data-bookable="false"', true)}<span><b>Not bookable</b><small>Hatched</small></span></li>`,
].join('');


const CSS = `
:root{--ink:${T.ink};--ink2:${T.ink2};--ink3:${T.ink3};--line:${T.hairline};--canvas:${T.canvas};--bar:rgba(255,255,255,.72);--ease:cubic-bezier(.32,.72,0,1);--dur:240ms}
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{font:14px/1.45 ${FONT};color:var(--ink);background:#fff;-webkit-font-smoothing:antialiased}
button{font:inherit;color:inherit}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
.app{display:grid;grid-template-rows:auto auto minmax(0,1fr);height:100dvh;min-height:560px}
header{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:16px;padding:8px 24px;background:var(--bar);-webkit-backdrop-filter:saturate(180%) blur(20px);backdrop-filter:saturate(180%) blur(20px);border-bottom:1px solid var(--line);position:relative;z-index:2}
.brand small{display:block;font-size:12px;color:var(--ink2)}
.brand h1{margin:0;font-size:20px;line-height:24px;font-weight:600;letter-spacing:-.02em}
.seg{position:relative;display:grid;grid-template-columns:repeat(3,1fr);padding:2px;border-radius:9px;background:rgba(118,118,128,.12);min-width:340px}
.seg button{position:relative;z-index:1;min-height:32px;padding:0 12px;border:0;background:none;border-radius:7px;font-size:13px;font-weight:500;color:var(--ink2);cursor:pointer;white-space:nowrap}
.seg button[aria-checked=true]{color:var(--ink)}
.thumb{position:absolute;top:2px;bottom:2px;left:2px;width:calc((100% - 4px)/3);border-radius:7px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.14),0 0 0 .5px rgba(0,0,0,.06);transition:transform 320ms var(--ease);will-change:transform}
[data-view=eg] .thumb{transform:translateX(100%)}[data-view=og] .thumb{transform:translateX(200%)}
.zoom{justify-self:end;display:flex;align-items:center;gap:4px}
.zoom button{width:32px;height:32px;border:1px solid var(--line);border-radius:8px;background:#fff;font-size:18px;line-height:1;cursor:pointer}
.zoom button:disabled{opacity:.35;cursor:default}
.zoom output{min-width:48px;text-align:center;font-variant-numeric:tabular-nums;font-size:13px;color:var(--ink2)}
[data-view="3d"] .zoom{visibility:hidden}
.opts{display:flex;flex-wrap:wrap;gap:8px 24px;align-items:center;padding:8px 24px;border-bottom:1px solid var(--line);background:#fff}
.opts .sep{flex:1}
.sw{display:inline-flex;align-items:center;gap:8px;min-height:28px;font-size:13px;cursor:pointer;position:relative}
.sw input{position:absolute;opacity:0;width:100%;height:100%;margin:0;cursor:pointer}
.sw .track{width:36px;height:22px;border-radius:11px;background:rgba(120,120,128,.32);position:relative;transition:background var(--dur) var(--ease);flex:none}
.sw .track::after{content:"";position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.3);transition:transform var(--dur) var(--ease)}
.sw input:checked+.track{background:var(--ink)}
.sw input:checked+.track::after{transform:translateX(14px)}
.sw input:focus-visible+.track{outline:2px solid var(--ink);outline-offset:2px}
.sw em{font-style:normal;font-size:12px;color:var(--ink2)}
[data-view]:not([data-view="3d"]) .only3d{visibility:hidden}
.main{display:grid;grid-template-columns:minmax(0,1fr) 300px;min-height:0}
#stage{position:relative;overflow:hidden;background:var(--canvas);min-height:0;contain:strict}
.lyr{position:absolute;inset:0;contain:strict;pointer-events:none}
.lyr>svg{display:block;width:100%;height:100%}
.lyr .floor-hit,.lyr .floor-label{pointer-events:all;cursor:pointer}
.lyr .floor-label{pointer-events:bounding-box}
.lyr .floor-hit{outline:none}
.lyr .floor-hit:hover,.lyr .floor-hit:focus-visible{fill:rgba(29,29,31,.05)}
.lyr .floor-hit:focus-visible{stroke:var(--ink);stroke-width:2}
.plan{pointer-events:auto}
.lyr.out,.lyr.out .floor-hit,.lyr.out .floor-label{pointer-events:none}
.off{content-visibility:hidden}
.scroller{position:absolute;inset:0;display:flex;overflow:auto;padding:16px;overscroll-behavior:contain}
.v2-flat{display:block;margin:auto;flex:none;user-select:none;-webkit-user-select:none}
.v2-flat:focus{outline:none}
.v2-flat:focus-visible{outline:2px solid var(--ink);outline-offset:6px;border-radius:4px}
.v2-flat .seat{outline:none}
.v2-flat .seat:not([data-bookable="false"]){cursor:pointer}
.v2-flat .seat:hover .top{stroke:var(--ink);stroke-width:1.2}
.v2-flat .seat:focus-visible .top{stroke:var(--ink);stroke-width:2}
aside{padding:24px;overflow:auto;border-left:1px solid var(--line);background:#fff;display:flex;flex-direction:column;gap:24px;contain:layout paint}
aside h2{margin:0 0 8px;font-size:12px;font-weight:600;color:var(--ink2)}
.card{border:1px solid var(--line);border-radius:12px;padding:16px;min-height:212px;flex:none;contain:layout paint}
.card .empty{color:var(--ink2);margin:0}
.card .id{font-size:28px;line-height:32px;font-weight:600;font-variant-numeric:tabular-nums;word-break:break-all}
.card .tag{font-size:12px;color:var(--ink2);margin-bottom:4px}
.card dl{margin:8px 0 0;display:grid;grid-template-columns:auto 1fr;gap:4px 16px}
.card dt{color:var(--ink2)}.card dd{margin:0}
.card .st{display:flex;align-items:center;gap:8px}
.card .st small,.legend small{display:block;color:var(--ink2);font-size:12px}
.sw3d{width:28px;height:22px;flex:none}
.legend{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.legend li{display:flex;align-items:center;gap:12px;min-height:28px}
.legend b{font-weight:500}
.note{margin:0;color:var(--ink2);font-size:13px}
aside a{color:var(--ink);text-underline-offset:3px}
@media (max-width:860px){
 .app{height:auto;min-height:100dvh;display:block}
 header{grid-template-columns:1fr auto;padding:8px 16px}
 .seg{grid-column:1/-1;grid-row:2;min-width:0}
 .opts{padding:8px 16px}
 .main{display:block}
 #stage{height:min(70dvh,640px)}
 aside{border-left:0;border-top:1px solid var(--line);padding:16px}
}
@media (max-width:520px){.seg .long{display:none}.seg button{padding:0 4px}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition-duration:0s!important;transition-delay:0s!important}}
@media (prefers-reduced-transparency:reduce){header{background:#fff;-webkit-backdrop-filter:none;backdrop-filter:none}}
@media (prefers-contrast:more){:root{--line:${T.ink3}}.card,.zoom button{border-color:var(--ink3)}.v2-flat .seat .top{stroke-width:1}}
${seatCss()}
`;

/* Motion model: five absolutely positioned layers (#s-eg, #p-eg, #s-og, #s-roof, #p-og) animate only transform + opacity
   with the Web Animations API. Every pose uses the same function list, so CSS interpolates it piecewise; a new click
   commits the running value (commitStyles) and starts from there. slab(f) lays plan f exactly on its 3D floor top. */
const JS = String.raw`
(()=>{
const D=JSON.parse(document.getElementById('v2-data').textContent);
const $=(s,r=document)=>r.querySelector(s),all=(s,r=document)=>[...r.querySelectorAll(s)];
const app=$('.app'),stage=$('#stage'),seg=$('.seg'),mq=matchMedia('(prefers-reduced-motion: reduce)');
const L={eg:$('#s-eg'),peg:$('#p-eg'),og:$('#s-og'),roof:$('#s-roof'),pog:$('#p-og')};
const flats={eg:$('#v2-eg'),og:$('#v2-og')},scr={eg:$('#p-eg .scroller'),og:$('#p-og .scroller')};
const hits={eg:$('#s-eg .floor-hit'),og:$('#s-og .floor-hit')};
const FV={eg:flats.eg.viewBox.baseVal,og:flats.og.viewBox.baseVal};
const EASE='cubic-bezier(.32,.72,0,1)',PAD=16,MIN=1,MAX=4,ID=[0,0,1,0,0],TILT=550,SLIDE=320;
let view='3d',selected=null,hoverId=null,focusId=null,last='h',roofOn=true,quiet=false;
let W=0,H=0; // set by the ResizeObserver's first callback, so loading forces no layout
const Z={eg:1,og:1},peekSrc={},flatSeat={},stackSeat={}; // Z: zoom per plan
all('.v2-flat .seat').forEach((s)=>{flatSeat[s.dataset.spotId]=s});
all('.v2-layer .seat').forEach((s)=>{stackSeat[s.dataset.spotId]=s});

/* ---- poses: [tx, ty, scale, rotateX deg, rotateZ deg] ---- */
const probe=document.createElement('i').style,canon=(t)=>(probe.transform=t,probe.transform); // the browser's own serialisation, so strings compare
const str=(p)=>canon('translate('+p[0]+'px,'+p[1]+'px) scale('+p[2]+') rotateX('+p[3]+'deg) rotateZ('+p[4]+'deg)');
const ty=(y)=>[0,y,1,0,0];
const kOf=(f,z)=>Math.max(.05,Math.min((W-2*PAD)/FV[f].width,(H-2*PAD)/FV[f].height))*z;
function size(f){const k=kOf(f,Z[f]);flats[f].style.width=FV[f].width*k+'px';flats[f].style.height=FV[f].height*k+'px'}
function slab(f){
 // layer px -> plan units -> stack units (planToStack) -> stage px, as translate * scale * rotateX * rotateZ about the stage centre
 const z=Z[f],v=FV[f],k=kOf(f,z),w=v.width*k,h=v.height*k,s=scr[f];
 const x=PAD+Math.max(0,(W-2*PAD-w)/2)-(z>1?s.scrollLeft:0),y=PAD+Math.max(0,(H-2*PAD-h)/2)-(z>1?s.scrollTop:0);
 const [a,b,c,d,e,g]=D.m[f],[vx,vy,vw,vh]=D.vb,ks=Math.min(W/vw,H/vh),r=ks/k;
 const ux=v.x-x/k,uy=v.y-y/k,ox=W/2,oy=H/2,A=a*r,B=b*r,C=c*r,Dd=d*r,sc=Math.hypot(A,C);
 const gx=ks*(a*ux+c*uy+e)+(W-vw*ks)/2-vx*ks,gy=ks*(b*ux+d*uy+g)+(H-vh*ks)/2-vy*ks;
 return [gx-ox+A*ox+C*oy,gy-oy+B*ox+Dd*oy,sc,Math.acos(Math.min(1,Math.hypot(B,Dd)/sc))*180/Math.PI,Math.atan2(-C,A)*180/Math.PI];
}
const peeking=()=>view==='3d'&&Object.keys(peekSrc).length>0;
function targets(v){
 const rm=mq.matches,d1=rm?0:H*.45,dp=rm?0:Math.min(96,H*.12),pk=v==='3d'&&peeking(),lift=pk&&!rm?-40:0,po=pk?.12:1;
 if(v==='3d')return {eg:[ID,1],og:[ty(lift),po],roof:[ty(lift),roofOn?po:0],peg:[slab('eg'),0],pog:[slab('og'),0]};
 if(v==='eg')return {eg:[ID,0],og:[ty(-d1),0],roof:[ty(-d1),0],peg:[ID,1],pog:[ty(-dp),0]};
 return {eg:[ty(d1),0],og:[ID,0],roof:[ty(-d1/2),0],peg:[ty(dp),0],pog:[ID,1]};
}
/* Animate layers to targets(view). spec(k) -> [duration, opacity delay, opacity duration, opacity easing], or null to snap. */
function run(prev,spec,keys=Object.keys(L)){
 const T=targets(view),P=prev&&targets(prev),rm=mq.matches;
 const from=keys.map((k)=>{const el=L[k],A=el.getAnimations();A.forEach((a)=>{a.commitStyles();a.cancel()});
  const o=el.style.opacity===''?1:+el.style.opacity;return [!A.length&&!o&&P?str(P[k][0]):el.style.transform||str(ID),o]});
 keys.forEach((k,i)=>{
  const el=L[k],[t0,o0]=from[i],t1=str(T[k][0]),o1=T[k][1],s=spec&&spec(k);
  el.style.transform=t1;el.style.opacity=o1;if(k!=='roof')el.classList.toggle('out',o1<1);
  const tok=el._tok={};
  if(!s||(!o0&&!o1)){el.classList.toggle('off',!o1);el.style.willChange='';return}
  el.classList.remove('off');el.style.willChange='transform,opacity';
  const [dur,od,odu,oe]=rm?[150,0,150,'linear']:s,ps=[];
  if(t0!==t1)ps.push(el.animate({transform:[t0,t1]},{duration:dur,easing:rm?(o0?'step-end':'step-start'):EASE}).finished);
  if(o0!==o1)ps.push(el.animate({opacity:[o0,o1]},{duration:odu,delay:od,easing:oe,fill:'backwards'}).finished);
  Promise.all(ps).then(()=>{if(el._tok===tok){if(el.style.willChange)el.style.willChange='';if(!o1)el.classList.add('off')}},()=>{});
 });
}
// 3D -> plan: the plan and its 3D floor crossfade in the first third while the rest moves away and fades.
// plan -> 3D: same path backwards; with the ease-out curve the plan lands early, so the crossfade sits at 25-60 %.
const tilt=(f,toPlan)=>(k)=>{const pair=k===f||k==='p'+f;if(k[0]==='p'&&!pair)return null;
 return toPlan?[TILT,0,TILT/3,pair?'linear':'ease-out']:[TILT,TILT*(pair?.25:.2),TILT*(pair?.35:.4),'linear']};
const slide=(k)=>k[0]==='p'?[SLIDE,0,SLIDE*.6,'ease-out']:null;

function go(v){
 if(v===view)return;
 const pv=view,inStage=stage.contains(document.activeElement);
 if(v==='3d')for(const k in peekSrc)delete peekSrc[k];
 else if(!L['p'+v].getAnimations().length)Z[v]=1; // a fresh entry starts at 100%; re-entering mid-exit keeps the zoom it is leaving with
 view=v;hoverId=focusId=null;
 run(pv,pv==='3d'||v==='3d'?tilt(v==='3d'?pv:v,v!=='3d'):slide);
 app.setAttribute('data-view',v);
 all('button',seg).forEach((b)=>{const on=b.dataset.v===v;b.setAttribute('aria-checked',String(on));b.tabIndex=on?0:-1});
 fit();render();
 if(inStage){quiet=true;(v==='3d'?hits[pv]:flats[v]).focus({preventScroll:true});quiet=false}
}

/* ---- peek: lift the upper floor while EG is pointed at or focused ---- */
function setPeek(src,on){
 const was=peeking();if(on)peekSrc[src]=1;else delete peekSrc[src];
 if(peeking()!==was)run(null,()=>[260,0,260,EASE],['og','roof']);
}
const floorOf=(t)=>{const h=t.closest&&t.closest('.floor-hit,.floor-label');return h&&h.getAttribute('data-floor')};
stage.addEventListener('pointerover',(e)=>setPeek('p',view==='3d'&&floorOf(e.target)==='eg'));
stage.addEventListener('pointerleave',()=>setPeek('p',false));
seg.addEventListener('pointerover',(e)=>setPeek('s',view==='3d'&&!!e.target.closest('[data-v=eg]')));
seg.addEventListener('pointerleave',()=>setPeek('s',false));
document.addEventListener('focusin',(e)=>setPeek('f',!quiet&&view==='3d'&&(floorOf(e.target)==='eg'||!!(e.target.closest&&e.target.closest('.seg [data-v=eg]')))));
document.addEventListener('focusout',(e)=>{if(!e.relatedTarget)setPeek('f',false)});

/* ---- seat panel (batched to one update per frame; the latest pointer or keyboard input wins) ---- */
function info(s){
 const bk=s.getAttribute('data-bookable')!=='false',key=bk?(s.getAttribute('data-status')||'none'):null;
 const st=D.statuses.find((x)=>x.key===key),f=D.floors[s.getAttribute('data-floor')];
 return {id:s.dataset.spotId,floor:f?f.name:'',furniture:s.getAttribute('data-furniture')||'Desk',bookable:bk,label:bk?st.label:'Not bookable',hint:bk&&st?st.hint:'',key};
}
const label=(s)=>{const i=info(s);s.setAttribute('aria-label',[i.id,i.floor,i.furniture,i.label].join(', '))};
let raf=0,shown='';
function render(){if(!raf)raf=requestAnimationFrame(paint)}
function paint(){
 raf=0;
 const id=(last==='f'?focusId||hoverId:hoverId||focusId)||selected,s=id&&flatSeat[id];
 const key=s?id+'|'+(id===selected)+'|'+s.getAttribute('data-status'):'';
 if(key===shown)return;shown=key;
 $('#i-empty').hidden=!!s;$('#i-body').hidden=!s;if(!s)return;
 const i=info(s);
 $('#i-tag').textContent=id===selected?'Selected':'Preview';
 $('#i-id').textContent=i.id;$('#i-floor').textContent=i.floor;$('#i-furn').textContent=i.furniture;
 $('#i-status').textContent=i.label+(i.hint?' - '+i.hint:'');
 const g=$('#i-sw .seat');g.setAttribute('data-bookable',String(i.bookable));
 if(i.key&&i.key!=='none')g.setAttribute('data-status',i.key);else g.removeAttribute('data-status');
}
function select(id){
 [selected,id].forEach((x,i)=>{if(!x)return;[flatSeat[x],stackSeat[x]].forEach((el)=>el&&el.classList.toggle('is-selected',i===1));flatSeat[x].setAttribute('aria-pressed',String(i===1))});
 selected=id;render();
}
function setDemo(on){
 for(const id in flatSeat){const st=on&&D.demo[id];
  [flatSeat[id],stackSeat[id]].forEach((el)=>{if(!el)return;if(st)el.setAttribute('data-status',st);else el.removeAttribute('data-status')});label(flatSeat[id])}
 render();
}

/* ---- zoom / fit ---- */
function fit(){
 const z=view==='3d'?1:Z[view];if(view!=='3d')size(view);
 $('#z-val').textContent=Math.round(z*100)+'%';
 $('#z-out').disabled=z<=MIN+1e-6;$('#z-in').disabled=z>=MAX-1e-6;
}
function setZoom(z){
 z=Math.max(MIN,Math.min(MAX,z));if(view==='3d'||Math.abs(z-Z[view])<1e-6)return;
 const s=scr[view],rx=(s.scrollLeft+s.clientWidth/2)/s.scrollWidth,ry=(s.scrollTop+s.clientHeight/2)/s.scrollHeight;
 Z[view]=z;fit();
 s.scrollLeft=rx*s.scrollWidth-s.clientWidth/2;s.scrollTop=ry*s.scrollHeight-s.clientHeight/2;
}
$('#z-in').addEventListener('click',()=>setZoom(Z[view]+.25));
$('#z-out').addEventListener('click',()=>setZoom(Z[view]-.25));
stage.addEventListener('wheel',(e)=>{if(view==='3d'||!(e.ctrlKey||e.metaKey))return;e.preventDefault();setZoom(Z[view]*Math.exp(-e.deltaY*.01))},{passive:false});
new ResizeObserver(([e])=>{const r=e.contentRect;if(r.width===W&&r.height===H)return;W=r.width;H=r.height;size('eg');size('og');fit();run(null,null)}).observe(stage);

/* ---- input (delegated) ---- */
seg.addEventListener('click',(e)=>{const b=e.target.closest('button');if(b)go(b.dataset.v)});
seg.addEventListener('keydown',(e)=>{
 const d=e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0;if(!d)return;
 const bs=all('button',seg),i=bs.findIndex((b)=>b.getAttribute('aria-checked')==='true'),n=bs[(i+d+bs.length)%bs.length];
 go(n.dataset.v);n.focus();e.preventDefault();
});
const seatOf=(t)=>t.closest&&t.closest('.v2-flat .seat');
stage.addEventListener('click',(e)=>{
 const f=floorOf(e.target);if(f&&view==='3d')return go(f);
 if(e.target.classList.contains('scroller'))return go('3d');
 const s=seatOf(e.target);if(s&&s.dataset.bookable!=='false')select(s.dataset.spotId);
});
stage.addEventListener('mouseover',(e)=>{const s=seatOf(e.target),id=s?s.dataset.spotId:null;if(id!==hoverId){hoverId=id;if(id)last='h';render()}});
stage.addEventListener('mouseleave',()=>{if(hoverId){hoverId=null;render()}});
stage.addEventListener('focusin',(e)=>{
 const s=seatOf(e.target);if(!s)return;
 const p=s.closest('.v2-flat');if(p._roving&&p._roving!==s)p._roving.tabIndex=-1;s.tabIndex=0;p._roving=s;
 focusId=s.dataset.spotId;last='f';render();
});
stage.addEventListener('focusout',(e)=>{if(focusId&&!(e.relatedTarget&&seatOf(e.relatedTarget))){focusId=null;render()}});
stage.addEventListener('keydown',(e)=>{
 const f=floorOf(e.target),s=seatOf(e.target);
 if((e.key==='Enter'||e.key===' ')&&(f||s)){e.preventDefault();if(f)go(f);else if(s.dataset.bookable!=='false')select(s.dataset.spotId);return}
 const dir={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];if(!dir||!s)return;
 e.preventDefault();
 const r=s.getBoundingClientRect(),cx=r.left+r.width/2,cy=r.top+r.height/2;let best=null,bs=1e9;
 all('.seat',s.closest('.v2-flat')).forEach((o)=>{if(o===s)return;const q=o.getBoundingClientRect(),dx=q.left+q.width/2-cx,dy=q.top+q.height/2-cy;
  const along=dir[0]*dx+dir[1]*dy;if(along<=1)return;const sc=along+2*Math.abs(dir[0]*dy-dir[1]*dx);if(sc<bs){bs=sc;best=o}});
 if(best)best.focus();
});
document.addEventListener('keydown',(e)=>{if(e.key==='Escape'&&view!=='3d')go('3d')});

/* ---- init ---- */
for(const f in hits){const h=hits[f],svg=h.closest('svg');
 h.setAttribute('tabindex','0');h.setAttribute('role','button');h.setAttribute('aria-label','Open '+D.floors[f].name.toLowerCase()+' plan');
 svg.removeAttribute('aria-hidden');svg.setAttribute('role','group');svg.setAttribute('aria-label','3D view, '+D.floors[f].name.toLowerCase())}
for(const f in flats){const svg=flats[f];svg.setAttribute('role','group');svg.tabIndex=-1;
 all('.seat',svg).forEach((s)=>{const bk=s.dataset.bookable!=='false';s.tabIndex=-1;s.setAttribute('role',bk?'button':'img');if(bk){s.setAttribute('aria-pressed','false');if(!svg._roving){svg._roving=s;s.tabIndex=0}}})}
$('#sw-roof').addEventListener('change',(e)=>{roofOn=e.target.checked;run(null,()=>[240,0,240,'ease'],['roof'])});
$('#sw-demo').addEventListener('change',(e)=>setDemo(e.target.checked));
roofOn=$('#sw-roof').checked;setDemo($('#sw-demo').checked);
fit();
// render each plan once while idle and invisible; content-visibility:hidden keeps that state, so the first open is cheap
requestIdleCallback(()=>['peg','pog'].forEach((k)=>{const el=L[k];if(!el.classList.contains('off'))return;el.classList.remove('off');flats[k.slice(1)].getBoundingClientRect();el.classList.add('off')}));
})();
`;

const sw = (id, label, on, cls = '', extra = '') =>
  `<label class="sw ${cls}"><input type="checkbox" role="switch" id="${id}"${on ? ' checked' : ''}><span class="track"></span><span>${label}${extra}</span></label>`;

/** layers = buildStackLayers() output; `stack` (the combined svg) is accepted and ignored for older callers. */
export function buildPreview({ eg, og, layers = buildStackLayers() }) {
  const data = {
    floors: Object.fromEntries(Object.entries(FLOORS).map(([k, f]) => [k, { name: f.name, short: f.short }])),
    statuses: STATUSES,
    demo: Object.fromEntries([...demoStatuses(FLOORS.eg.places), ...demoStatuses(FLOORS.og.places)]),
    vb: layers.viewBox,
    m: layers.planToStack,
  };
  const json = JSON.stringify(data).replaceAll('<', '\\u003c');
  const L = layers.layers;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>HSG Library A09 · Floor map v2</title>
<style>${CSS}</style>
</head>
<body>
<div class="app" data-view="3d">
<header>
 <div class="brand"><small>HSG Library · A09</small><h1>Floor map</h1></div>
 <div class="seg" role="radiogroup" aria-label="View"><span class="thumb"></span>
  <button type="button" role="radio" aria-checked="true" data-v="3d">3D</button>
  <button type="button" role="radio" aria-checked="false" data-v="eg" tabindex="-1"><span class="long">Ground floor </span>EG</button>
  <button type="button" role="radio" aria-checked="false" data-v="og" tabindex="-1"><span class="long">Upper floor </span>OG</button>
 </div>
 <div class="zoom" role="group" aria-label="Zoom"><button type="button" id="z-out" aria-label="Zoom out">&minus;</button><output id="z-val" aria-live="polite">100%</output><button type="button" id="z-in" aria-label="Zoom in">+</button></div>
</header>
<div class="opts">
 ${sw('sw-roof', 'Glass roof', true, 'only3d')}
 <span class="sep"></span>
 ${sw('sw-demo', 'Demo statuses', true, '', ' <em>(fake data)</em>')}
</div>
<div class="main">
 <div id="stage">
  <div class="lyr" id="s-eg">${clean(L.eg)}</div>
  <div class="lyr plan off out" id="p-eg" style="opacity:0"><div class="scroller">${clean(eg)}</div></div>
  <div class="lyr" id="s-og">${clean(L.og)}</div>
  <div class="lyr" id="s-roof">${clean(L.roof)}</div>
  <div class="lyr plan off out" id="p-og" style="opacity:0"><div class="scroller">${clean(og)}</div></div>
 </div>
 <aside>
  <section aria-labelledby="h-seat"><h2 id="h-seat">Seat</h2>
   <div class="card" aria-live="polite">
    <p class="empty" id="i-empty">Select a seat to see its details.</p>
    <div id="i-body" hidden>
     <div class="tag" id="i-tag"></div>
     <div class="id" id="i-id"></div>
     <dl><dt>Floor</dt><dd id="i-floor"></dd><dt>Furniture</dt><dd id="i-furn"></dd><dt>Status</dt><dd class="st"><span id="i-sw">${swatch('data-bookable="true"')}</span><span id="i-status"></span></dd></dl>
    </div>
   </div>
  </section>
  <section aria-labelledby="h-leg"><h2 id="h-leg">Legend</h2><ul class="legend">${legend}</ul></section>
  <p class="note">Schematic layout. Not live availability; demo statuses are fake.</p>
  <a href="../library-map/map-preview.html">Compare with the current version (v1)</a>
 </aside>
</div>
</div>
<script type="application/json" id="v2-data">${json}</script>
<script>${JS}</script>
</body>
</html>
`;
}

if (isMain(import.meta.url)) {
  const read = (n) => path.join(DIR, n);
  const miss = ['eg.svg', 'og.svg'].filter((n) => !fs.existsSync(read(n)));
  if (miss.length) {
    console.error(`Missing ${miss.join(', ')} in ${DIR}. Run build-flat.mjs first (or build.mjs).`);
    process.exit(1);
  }
  const html = buildPreview({ eg: fs.readFileSync(read('eg.svg'), 'utf8'), og: fs.readFileSync(read('og.svg'), 'utf8') });
  fs.writeFileSync(read('preview.html'), html, 'utf8');
  console.log(`preview.html ${Math.round(Buffer.byteLength(html) / 1024)} KB`);
}
