import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
const origin='http://127.0.0.1:5212'
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','5212','--strictPort'],{stdio:'ignore',windowsHide:true})
const pause=ms=>new Promise(r=>setTimeout(r,ms))
const day=86400000, base=Date.now(), start=base-hour(),ends=start+7*day
function hour(){return 3600000}
const legacy={id:'legacy-business',name:'Legacy Cafe QA',trial_ends_at:new Date(ends).toISOString(),paid_until:null,subscription_status:'trial',subscription_plan:null,trial_used:true,category:'Cafe',address:'Example',phone:'0000000000',google_review_url:'https://example.invalid/review',slug:'legacy'}
const paid={...legacy,id:'paid-business',name:'Paid Shop QA',trial_ends_at:null,paid_until:new Date(base+30*day).toISOString(),subscription_status:'active',subscription_plan:'monthly'}
const fresh={...legacy,id:'fresh-business',name:'New Cafe QA',trial_ends_at:new Date(base+7*day).toISOString()}
const old={...legacy,id:'expired-business',name:'Expired Cafe QA',trial_ends_at:new Date(base-day).toISOString(),subscription_status:'expired'}
const foreign={...legacy,id:'foreign-business',name:'Foreign scope QA'}
const businessById=Object.fromEntries([legacy,paid,fresh,old,foreign].map(b=>[b.id,b]))
let browser
async function fixture(scenario,width){
 let count=0,acked=false
 const log={ack:[],status:[],outside:[],unexpected:[]}
 const c=await browser.newContext({viewport:{width,height:720},reducedMotion:'reduce'})
 await c.addInitScript(()=>{const now=Math.floor(Date.now()/1000);localStorage.setItem('sb-smoke-auth-token',JSON.stringify({access_token:'smoke-access-token',token_type:'bearer',expires_in:3600,expires_at:now+3600,refresh_token:'smoke-refresh-token',user:{id:'smoke-user',email:'smoke@example.test',app_metadata:{provider:'email',providers:['email']},user_metadata:{},aud:'authenticated',created_at:new Date().toISOString()}}))})
 await c.route('**/*',async r=>{
  const u=new URL(r.request().url()),p=u.pathname,m=r.request().method(),headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'}
  if(u.origin===origin)return r.continue()
  if(u.hostname==='smoke.supabase.co')return r.fulfill({status:200,json:{id:'smoke-user',email:'smoke@example.test'},headers})
  if(u.hostname==='fonts.googleapis.com')return r.fulfill({status:200,body:'',contentType:'text/css'})
  if(m==='OPTIONS')return r.fulfill({status:204,headers})
  if(p==='/api/billing/launch-offer')return r.fulfill({status:200,json:{active:false},headers})
  if(!((u.hostname==='127.0.0.1'&&u.port==='4001')||u.hostname==='smoke-api.invalid')){log.outside.push(u.hostname);return r.abort()}
  assert.equal(r.request().headers().authorization,'Bearer smoke-access-token')
  if(p==='/api/business')return r.fulfill({status:200,json:[legacy,paid,fresh,old,foreign],headers})
  if(p.startsWith('/api/business/'))return r.fulfill({status:200,json:businessById[p.split('/').at(-1)]||legacy,headers})
  if(p.startsWith('/api/analytics/'))return r.fulfill({status:200,json:{stats:{totalScans:0,totalRatings:0,totalGenerated:0,totalClicks:0,avgRating:0},recentActivity:[]},headers})
  if(p==='/api/billing/status'){
   const id=u.searchParams.get('business_id'),b=businessById[id]||legacy
   log.status.push(id)
   const isPaid=id===paid.id, isExpired=id===old.id, isLegacy=id===legacy.id||id===foreign.id
   const notice=isLegacy||scenario==='paid-stale-notice'&&isPaid?{business_id:id,owner_id:id===foreign.id?'foreign-owner':'smoke-user',start_at:new Date(start).toISOString(),expires_at:new Date(ends).toISOString(),acknowledged:acked}:null
   if(scenario==='wrong-business'&&notice)notice.business_id=paid.id
   if(scenario==='wrong-expiry'&&notice)notice.expires_at=new Date(ends+1000).toISOString()
   if(scenario==='stale'&&id===legacy.id)await pause(700)
   return r.fulfill({status:200,json:{business_id:id,subscription_status:isPaid?'active':isExpired?'expired':'trial',plan_kind:isPaid?'paid':'trial',subscription_plan:b.subscription_plan,trial_ends_at:b.trial_ends_at,paid_until:b.paid_until,access_expires_at:b.paid_until||b.trial_ends_at,server_time:new Date(Date.now()).toISOString(),checkout_enabled:true,checkout_mode:'production',is_trial:!isPaid&&!isExpired,is_active:isPaid,is_expired:isExpired,trial_lock_enforced:true,legacy_trial_notice:notice},headers})
  }
  if(p==='/api/billing/payments')return r.fulfill({status:200,json:{payments:[]},headers})
  if(p==='/api/billing/legacy-trial/acknowledge'){
    const req=r.request().postDataJSON();log.ack.push(req)
    assert.equal(req.business_id,legacy.id)
    count++
    if(scenario==='retry'&&count===1)return r.fulfill({status:503,json:{message:'Synthetic unavailable'},headers})
    if(scenario==='wrong-ack'&&count===1)return r.fulfill({status:200,json:{business_id:paid.id,acknowledged:true},headers})
    acked=true;return r.fulfill({status:200,json:{business_id:legacy.id,acknowledged:true},headers})
  }
  log.unexpected.push(p);return r.fulfill({status:404,json:{message:'Unexpected fixture'},headers})
 })
 return {c,log}
}
async function run(scenario,width,path){
 const {c,log}=await fixture(scenario,width),p=await c.newPage(),errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 try{
  await p.goto(origin+path,{waitUntil:'domcontentloaded'})
  await p.getByLabel('Countdown',{exact:true}).first().waitFor({timeout:15000})
  const dialog=p.getByRole('dialog',{name:'Your 7-Day Free Trial is ready'})
  if(['paid','paid-stale-notice','fresh','expired','foreign','wrong-business','wrong-expiry'].includes(scenario)){
   await pause(250);assert.equal(await dialog.count(),0)
   if(scenario==='paid'||scenario==='paid-stale-notice')await p.getByRole('meter',{name:'Plan time remaining'}).waitFor()
   if(scenario==='expired'){assert.match(await p.getByLabel('Countdown',{exact:true}).first().innerText(),/^0s$/);await p.getByText('Your free trial has ended.',{exact:false}).waitFor();await p.getByRole('link',{name:'Upgrade plan'}).waitFor()}
   if(scenario==='fresh'){await p.getByRole('heading',{name:'7-Day Free Trial'}).waitFor();await p.getByRole('meter',{name:'Trial time remaining'}).waitFor()}
  }else{
   await dialog.waitFor()
   assert.equal(await dialog.getByRole('meter',{name:'Trial time remaining'}).count(),1)
   assert.equal(await dialog.locator('time').first().getAttribute('datetime'),new Date(start).toISOString())
   assert.equal(await dialog.locator('time').last().getAttribute('datetime'),new Date(ends).toISOString())
   assert.ok(await dialog.getByRole('button',{name:'Start your free trial'}).isVisible())
   const box=await dialog.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width&&box.y>=0&&box.y+box.height<=720)
   assert.equal(log.ack.length,0)
   if(scenario==='ack'&&width===390&&path.startsWith('/dashboard?'))await p.screenshot({path:'legacy-trial-modal-synthetic.png'})
   if(scenario==='retry'||scenario==='wrong-ack'){
    await dialog.getByRole('button',{name:'Start your free trial'}).click();await dialog.getByRole('alert').waitFor();assert.equal(await dialog.count(),1)
   }
   if(scenario==='dismiss')await dialog.getByRole('button',{name:'Dismiss free trial notice'}).click()
   else if(scenario==='escape')await p.keyboard.press('Escape')
   else await dialog.getByRole('button',{name:'Start your free trial'}).click()
   await dialog.waitFor({state:'hidden'})
   assert.equal(log.ack.length,['retry','wrong-ack'].includes(scenario)?2:1)
   const expiry=await p.locator('time').last().getAttribute('datetime')
   assert.equal(expiry,new Date(ends).toISOString())
   await p.reload({waitUntil:'domcontentloaded'})
   await p.getByLabel('Countdown',{exact:true}).first().waitFor()
   assert.equal(await dialog.count(),0)
   assert.equal(await p.locator('time').last().getAttribute('datetime'),expiry)
   assert.equal(log.ack.length,['retry','wrong-ack'].includes(scenario)?2:1)
   if(scenario==='ack'&&width===390)await p.screenshot({path:'legacy-trial-ack-synthetic.png',fullPage:true})
  }
  assert.equal(errors.length,0,errors.join(';'));assert.equal(log.outside.length,0,JSON.stringify(log.outside));assert.ok(log.unexpected.every(x=>x==='/api/auth/me'),log.unexpected.join(','))
  console.log('PASS',scenario,width,path)
 }finally{await c.close()}
}
try{
 for(let i=0;i<50;i++){try{if((await fetch(origin)).ok)break}catch{};await pause(300)}
 browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true})
 for(const width of [320,390,1280])await run('ack',width,'/dashboard?business_id='+legacy.id)
 for(const scenario of ['dismiss','escape','retry','wrong-ack','wrong-business','wrong-expiry'])await run(scenario,390,'/dashboard?business_id='+legacy.id)
 for(const scenario of ['paid','paid-stale-notice','fresh','expired','foreign'])await run(scenario,390,'/dashboard?business_id='+({paid:paid.id,'paid-stale-notice':paid.id,fresh:fresh.id,expired:old.id,foreign:foreign.id}[scenario]))
 await run('ack',390,'/dashboard/business')
 await run('ack',390,'/dashboard/settings?tab=billing&business_id='+legacy.id)
 await run('ack',390,'/dashboard/settings?tab=account&business_id='+legacy.id)
 const {c,log}=await fixture('stale',390),page=await c.newPage()
 try{
  await page.goto(origin+'/dashboard?business_id='+legacy.id,{waitUntil:'domcontentloaded'})
  await page.locator('#dashboard-business').selectOption(paid.id)
  await page.getByRole('meter',{name:'Plan time remaining'}).waitFor()
  await pause(1000)
  assert.equal(await page.getByRole('dialog').count(),0)
  assert.equal(log.ack.length,0)
  console.log('PASS stale legacy status after business switch')
 }finally{await c.close()}
 console.log('LEGACY TRIAL BROWSER TESTS PASSED')
}finally{await browser?.close();server.kill()}
