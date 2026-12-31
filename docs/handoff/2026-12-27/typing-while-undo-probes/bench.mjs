import { createRequire } from 'module'; const r=createRequire('/home/user/KleiKodeshProject/KitveiHakodesh/vue-frontend/'); 
const root='/home/user/KleiKodeshProject/KitveiHakodesh/vue-frontend'
const { build }=r('esbuild'); const { chromium }=createRequire('/')('playwright')
const out=await build({entryPoints:[process.argv[2]],bundle:true,write:false,format:'iife',alias:{'@':root+'/src'}})
const b=await chromium.launch(); const p=await b.newPage(); await p.addScriptTag({content:out.outputFiles[0].text})
console.log(JSON.stringify(await p.evaluate(()=>{
 let s='<p dir="ltr" style="font-size:12pt;">'; for(let i=0;i<10000;i++) s+=i%2?`<span style="font-style:italic;">wo${i} </span>`:`<span style="color:#112233;">ab${i} </span>`; s+='end</p>'
 const len=new DOMParser().parseFromString(s,'text/html').body.textContent.length, res={}
 for(const k of ['old','now']){ const m=window[k], t=(f)=>{const a=[];let v;for(let i=0;i<7;i++){const x=performance.now();v=f();a.push(performance.now()-x)}a.sort((x,y)=>x-y);return [Math.round(a[3]),v]}
  const [d,html]=t(()=>m.drawRunFormat(s,0,len,{bold:true})); const [key]=t(()=>k==='old'?m.isSameDrawing(html,s):m.isWrittenAlike(html,s))
  const file=html.replace(/<span style="([^"]*)">wo(\d)/g,'<span style="$1">w</span><span style="$1">o$2')
  const [reply,same]=t(()=>m.isSameDrawing(html,file)); const none=m.drawRunFormat(html,0,len,{bold:true}); res[k]={draw:d,compareAtKey:key,compareReply:reply,same,nothing:none===html, known:html!==null} }
 return res})))
await b.close()
