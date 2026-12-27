import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
const origin='http://127.0.0.1:5247'
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','5247','--strictPort'],{stdio:'ignore',windowsHide:true})
const delay=ms=>new Promise(r=>setTimeout(r,ms))
let browser
const offer=(remainingMs=80000)=>({active:true,expiresAt:new Date(Date.now()+remainingMs).toISOString(),remainingMs,code:'RATEVO100',amountPaise:100,regularAmountPaise:9900,currency:'INR',days:30})
async function run(width,path,kind='active'){
 const owner=path.startsWith('/dashboard'), c=await browser.newContext({viewport:{width,height:700},reducedMotion:'reduce'})
 let reads=0,mode=kind
 if(owner)await c.addInitScript(()=>{const t=Math.floor(Date.now()/1000);localStorage.setItem('sb-smoke-auth-token',JSON.stringify({access_token:'smoke-access-token',token_type:'bearer',expires_in:3600,expires_at:t+3600,refresh_token:'smoke-refresh-token',user:{id:'smoke-user',email:'smoke@example.test',app_metadata:{provider:'email',providers:['email']},user_metadata:{},aud:'authenticated',created_at:new Date().toISOString()}}))})
 const biz={id:'smoke-business',name:'Synthetic Cafe',category:'Cafe',slug:'demo',subscription_status:'active',subscription_plan:'monthly',paid_until:new Date(Date.now()+86400000).toISOString()}
 await c.route('**/*',async r=>{
  const u=new URL(r.request().url()),p=u.pathname,m=r.request().method(),headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'}
  if(u.origin===origin)return r.continue()
  if(u.hostname==='fonts.googleapis.com')return r.fulfill({status:200,body:'',contentType:'text/css'})
  if(u.hostname==='smoke.supabase.co')return r.fulfill({status:200,json:{id:'smoke-user',email:'smoke@example.test'},headers})
  if(m==='OPTIONS')return r.fulfill({status:204,headers})
  if(u.hostname!=='127.0.0.1'||u.port!=='4001')return r.abort()
  if(p==='/api/billing/launch-offer'){
   reads++;assert.equal(r.request().headers().authorization,undefined)
   if(mode==='error')return r.fulfill({status:503,json:{active:false},headers})
   const json=mode==='off'?{active:false}:mode==='invalid'?{...offer(),amountPaise:99}:mode==='expires'?offer(2000):offer()
   return r.fulfill({status:200,json,headers})
  }
  if(p==='/api/business')return r.fulfill({status:200,json:[biz],headers})
  if(p==='/api/billing/status')return r.fulfill({status:200,json:{...biz,business_id:biz.id,checkout_enabled:true,checkout_mode:'production',is_active:true,legacy_trial_notice:null},headers})
  if(p.includes('/review/public/business/'))return r.fulfill({status:200,json:biz,headers})
  if(p.includes('/review/session/'))return r.fulfill({status:200,json:{business_id:biz.id,generated_review:'Synthetic draft'},headers})
  return r.fulfill({status:200,json:{},headers})
 })
 const p=await c.newPage(),errors=[]
 p.setDefaultTimeout(8000);p.on('pageerror',e=>errors.push(e.message))
 try{
  await p.goto(origin+path,{waitUntil:'domcontentloaded'})
  const banner=p.getByRole('complementary',{name:'Ratevo launch offer'})
  if(kind==='excluded'){
   await delay(900);assert.equal(reads,0);assert.equal(await banner.count(),0)
  }else if(['off','invalid','error'].includes(kind)){
   await p.waitForFunction(()=>document.readyState==='complete')
   await delay(500);assert.ok(reads>0);assert.equal(await banner.count(),0)
  }else{
   await banner.waitFor();assert.ok((await banner.innerText()).includes('RATEVO100'))
   assert.equal(await banner.getByRole('link').getAttribute('href'),owner?'/dashboard/settings?tab=billing&business_id=smoke-business':'/signup')
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.equal(await banner.getByRole("link").evaluate(el=>getComputedStyle(el).color),"rgb(0, 0, 0)")
   const box=await banner.boundingBox();assert.ok(box.y<30&&box.height<=90)
   if(kind==='expires'){await banner.waitFor({state:'hidden',timeout:5000})}
   if(kind==='refresh'){mode='off';await p.evaluate(()=>window.dispatchEvent(new Event('focus')));await banner.waitFor({state:'hidden'});assert.ok(reads>1)}
   if(kind==='active'&&path==='/')await p.screenshot({path:'launch-banner-'+width+'-synthetic.png'})
  }
  assert.equal(errors.length,0,errors.join(';'))
  console.log('PASS banner',width,path,kind)
 }finally{await c.close()}
}
try{
 for(let i=0;i<50;i++){try{if((await fetch(origin)).ok)break}catch{};await delay(300)}
 browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true})
 for(const width of [320,390,1280])await run(width,'/')
 await run(390,'/login');await run(390,'/signup');await run(390,'/dashboard/settings?tab=billing&business_id=smoke-business')
 await run(390,'/','expires');await run(390,'/','refresh');await run(390,'/','off');await run(390,'/','invalid');await run(390,'/','error')
 await run(390,'/r/demo','excluded');await run(390,'/r/demo/result?session=smoke-session','excluded')
 await run(390,'/billing/result?order_id=smoke-order&business_id=smoke-business','excluded')
 console.log('ALL LAUNCH BANNER BROWSER TESTS PASS')
}finally{await browser?.close();server.kill()}
