import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
const origin='http://127.0.0.1:5208'
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','5208','--strictPort'],{stdio:['ignore','pipe','pipe'],windowsHide:true})
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const legacy={id:'legacy-business',name:'Synthetic Legacy',subscription_status:'trial',trial_used:false,paid_until:null,trial_ends_at:null,subscription_plan:null,phone:'0000000000'}
const normal={...legacy,id:'normal-business',name:'Synthetic Normal'}
const payment=id=>({id:'payment-'+id,business_id:id,owner_id:'smoke-user',cashfree_order_id:'order-'+id,plan_id:'monthly',amount_paise:9900,status:'pending',created_at:'2026-12-01T12:00:00Z',review_reason:null,cashfree_payment_id:null,paid_at:null})
let browser
const results=[]
async function context(scenario){
 const log={cancels:[],status:[],history:[],quotes:[],orders:[],outside:[],auth:[]}
 let row=payment(legacy.id),normalRow=payment(normal.id)
 if(scenario==='held')row.review_reason='synthetic-review'
 if(scenario==='wrong-owner')row.owner_id='other-user'
 if(scenario==='wrong-row-scope')row.business_id='other-business'
 if(scenario==='paid-row'){row.status='paid';row.paid_at='2026-12-01T13:00:00Z'}
 if(scenario==='bad-order-id')row.cashfree_order_id='bad/order'
 const c=await browser.newContext({viewport:{width:390,height:700},reducedMotion:'reduce'})
 await c.addInitScript(()=>{const now=Math.floor(Date.now()/1000);localStorage.setItem('sb-smoke-auth-token',JSON.stringify({access_token:'smoke-access-token',token_type:'bearer',expires_in:3600,expires_at:now+3600,refresh_token:'smoke-refresh-token',user:{id:'smoke-user',email:'smoke@example.test',app_metadata:{provider:'email',providers:['email']},user_metadata:{},aud:'authenticated',created_at:new Date().toISOString()}}));window.__checkoutCalls=[];window.Cashfree=options=>({checkout:async config=>{window.__checkoutCalls.push({options,config});return {}}})})
 await c.route('**/*',async r=>{
  const u=new URL(r.request().url()),p=u.pathname,m=r.request().method(),headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'}
  if(u.origin===origin)return r.continue()
  if(u.hostname==='smoke.supabase.co')return r.fulfill({status:200,json:{id:'smoke-user',email:'smoke@example.test'},headers})
  if(u.hostname==='fonts.googleapis.com')return r.fulfill({status:200,body:'',contentType:'text/css'})
  if(m==='OPTIONS')return r.fulfill({status:204,headers})
  if(p==='/api/billing/launch-offer')return r.fulfill({status:200,json:{active:false},headers})
  if(u.hostname!=='127.0.0.1'||u.port!=='4001'){log.outside.push(u.hostname);return r.abort()}
  log.auth.push(r.request().headers()['authorization'])
  if(p==='/api/business')return r.fulfill({status:200,json:[legacy,normal],headers})
  const id=u.searchParams.get('business_id'),active=(id===legacy.id?row:normalRow).status==='paid'
  if(p==='/api/billing/status'){log.status.push(id);return r.fulfill({status:200,json:{business_id:id,subscription_status:active?'active':'trial',subscription_plan:active?'monthly':null,trial_ends_at:null,paid_until:active?'2027-12-01T00:00:00Z':null,checkout_enabled:true,checkout_mode:'production',is_trial:!active,is_active:active},headers})}
  if(p==='/api/billing/payments'){log.history.push(id);return r.fulfill({status:200,json:{payments:[id===legacy.id?row:normalRow]},headers})}
  if(p==='/api/billing/cancel-order'){
   const req=r.request().postDataJSON();log.cancels.push(req)
   if(['stale','busy'].includes(scenario))await delay(1500)
   if(scenario==='error')return r.fulfill({status:409,json:{message:'Cancellation unavailable'},headers})
   const target=req.business_id===legacy.id?row:normalRow
   let outcome=['closed','paid','pending','review'].includes(scenario)?scenario:'closed'
   if(scenario==='wrong-response-scope')return r.fulfill({status:200,json:{outcome:'closed',business_id:normal.id,order_id:req.order_id},headers})
   if(scenario==='wrong-response-order')return r.fulfill({status:200,json:{outcome:'closed',business_id:req.business_id,order_id:'foreign-order'},headers})
   if(scenario==='invalid-outcome')return r.fulfill({status:200,json:{outcome:'mystery',business_id:req.business_id,order_id:req.order_id},headers})
   if(outcome==='closed'){target.status='failed';target.close_reason='TERMINATED'}
   if(outcome==='paid'){target.status='paid';target.paid_at='2026-12-01T13:00:00Z';target.cashfree_payment_id='synthetic-payment'}
   return r.fulfill({status:200,json:{outcome,business_id:req.business_id,order_id:req.order_id},headers})
  }
  if(p==='/api/billing/coupon/quote'){
   const req=r.request().postDataJSON();log.quotes.push(req)
   return r.fulfill({status:200,json:{business_id:req.business_id,plan_id:'monthly',amount_paise:100,currency:'INR',checkout_mode:'production',expires_at:new Date(Date.now()+60000).toISOString(),coupon_state:'eligible'},headers})
  }
  if(p==='/api/billing/orders'){
   const req=r.request().postDataJSON();log.orders.push(req)
   return r.fulfill({status:200,json:{payment_session_id:'synthetic-session',order_id:'synthetic-order',checkout_mode:'production',amount_paise:req.coupon_code?100:9900},headers})
  }
  return r.fulfill({status:404,json:{message:'Unexpected fixture endpoint'},headers})
 });return {c,log}
}
async function run(scenario){
 const {c,log}=await context(scenario),p=await c.newPage(),errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 try{
  await p.goto(origin+'/dashboard/settings?tab=billing&business_id='+legacy.id,{waitUntil:'domcontentloaded'})
  const cancel=p.getByRole('button',{name:'Cancel checkout'}),monthly=p.locator('input[name=billing-plan][value=monthly]')
  await p.getByRole('heading',{name:'Payment History'}).waitFor();await p.getByText('monthly',{exact:true}).last().waitFor()
  if(['held','wrong-owner','wrong-row-scope','paid-row','bad-order-id'].includes(scenario)){
   assert.equal(await cancel.count(),0);assert.equal(log.cancels.length,0)
  }else if(scenario==='reject'){
   await cancel.waitFor();p.once('dialog',d=>{assert.match(d.message(),/Cancel this unpaid checkout/);return d.dismiss()})
   await cancel.click();assert.equal(log.cancels.length,0);assert.ok(await cancel.isEnabled())
  }else{
   if(scenario==='stale'){await p.locator('#billing-business').selectOption(normal.id);await cancel.waitFor()}
   if(scenario==='busy'){await monthly.check();assert.ok(await p.getByRole('button',{name:/Pay ₹99\/month/}).isEnabled())}
   p.once('dialog',d=>{assert.match(d.message(),/Cancel this unpaid checkout/);return d.accept()})
   await cancel.click()
   if(scenario==='busy'){
    const checking=p.getByRole('button',{name:'Checking checkout…'});await checking.waitFor()
    assert.ok(await checking.isDisabled());assert.ok(await p.locator('#billing-business').isDisabled());assert.ok(await monthly.isDisabled())
    assert.ok(await p.getByRole('button',{name:/Pay ₹99\/month/}).isDisabled())
   }
   if(scenario==='stale'){
    await p.goBack();await delay(1800)
    assert.equal(await p.getByText('Checkout closed. Choose a plan', {exact:false}).count(),0)
    await cancel.waitFor();assert.equal(await p.locator('#billing-business').inputValue(),legacy.id)
   }else if(['closed','busy'].includes(scenario)){
    await p.getByText('Checkout closed. Choose a plan', {exact:false}).waitFor();await p.getByText('Cancelled',{exact:true}).waitFor();assert.equal(await cancel.count(),0)
    assert.ok(log.status.filter(id=>id===legacy.id).length>=2);assert.ok(log.history.filter(id=>id===legacy.id).length>=2)
    if(scenario==='closed'){
     await monthly.check();await p.locator('#billing-coupon').fill('synthetic-coupon');await p.getByRole('button',{name:'Apply',exact:true}).click()
     const pay1=p.getByRole('button',{name:'Pay ₹1 for 30 days'});await pay1.waitFor();assert.ok(await pay1.isEnabled());assert.equal(log.quotes.length,1)
     await p.screenshot({path:'cancel-checkout-synthetic.png',fullPage:true})
    }
   }else if(scenario==='paid'){
    await p.getByText('Payment was already received and verified.',{exact:false}).waitFor();await p.getByText('Paid',{exact:true}).waitFor();assert.equal(await cancel.count(),0)
    assert.ok(log.status.filter(id=>id===legacy.id).length>=2);assert.ok(log.history.filter(id=>id===legacy.id).length>=2)
   }else{
    const message=scenario==='pending'?'Checkout is still pending.':scenario==='review'?'Checkout requires payment review.':'Cancellation could not be confirmed.'
    await p.getByText(message,{exact:false}).waitFor();await p.getByText('Pending',{exact:true}).waitFor();await cancel.waitFor()
    assert.equal(await p.getByText('Cancelled',{exact:true}).count(),0)
   }
   assert.deepEqual(log.cancels,[{business_id:scenario==='stale'?normal.id:legacy.id,order_id:'order-'+(scenario==='stale'?normal.id:legacy.id)}])
  }
  assert.equal(errors.length,0,errors.join(';'));assert.equal(log.outside.length,0,JSON.stringify(log.outside));assert.ok(log.auth.every(x=>x==='Bearer smoke-access-token'));assert.equal(log.orders.length,0);assert.equal(await p.evaluate(()=>window.__checkoutCalls.length),0)
  results.push(scenario);console.log('PASS',scenario)
 }finally{await c.close()}
}
try{
 for(let i=0;i<50;i++){try{if((await fetch(origin)).ok)break}catch{};await delay(300)}
 browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true})
 for(const s of ['reject','closed','paid','pending','review','wrong-response-scope','wrong-response-order','invalid-outcome','error','stale','busy','held','wrong-owner','wrong-row-scope','paid-row','bad-order-id'])await run(s)
 console.log('CANCEL CHECKOUT BROWSER TESTS PASSED',results.length)
}finally{await browser?.close();server.kill()}
