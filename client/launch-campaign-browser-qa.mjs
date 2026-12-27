import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
const origin='http://127.0.0.1:5237'
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','5237','--strictPort'],{stdio:['ignore','pipe','pipe'],windowsHide:true})
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const legacy={id:'legacy-business',name:'Synthetic Legacy',subscription_status:'trial',trial_used:false,paid_until:null,trial_ends_at:null,subscription_plan:null,phone:'0000000000'}
const normal={...legacy,id:'normal-business',name:'Synthetic Normal'}
const code='ratevo100'
let browser
const records=[]
async function context(scenario){
 const log={quotes:[],orders:[],outside:[],auth:[]};const c=await browser.newContext({viewport:{width:390,height:700},reducedMotion:'reduce'})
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
  const id=u.searchParams.get('business_id')
  if(p==='/api/billing/status')return r.fulfill({status:200,json:{business_id:id,subscription_status:'trial',subscription_plan:null,trial_ends_at:null,paid_until:null,checkout_enabled:scenario!=='disabled',checkout_mode:'production',is_trial:true,is_active:false},headers})
  if(p==='/api/billing/payments')return r.fulfill({status:200,json:{payments:[]},headers})
  if(p==='/api/billing/coupon/quote'){
   const req=r.request().postDataJSON();log.quotes.push(req)
   if(scenario==='invalid')return r.fulfill({status:409,json:{message:'Coupon unavailable'},headers})
   if(scenario==='used')return r.fulfill({status:409,json:{code:'LAUNCH_COUPON_USED'},headers})
   if(scenario==='launch-expired')return r.fulfill({status:409,json:{code:'LAUNCH_COUPON_EXPIRED'},headers})
   if(scenario==='previous-pending')return r.fulfill({status:409,json:{code:'PENDING_CHECKOUT',message:'A previous checkout is still open. Continue it or wait until it closes or expires before applying a coupon.'},headers})
   if(['stale-input','stale-scope','stale-plan'].includes(scenario))await delay(1000)
   const quote={business_id:scenario==='wrong-scope'?'wrong-business':req.business_id,plan_id:scenario==='wrong-plan'?'yearly':'monthly',amount_paise:scenario==='wrong-price'?9900:100,currency:scenario==='wrong-currency'?'USD':'INR',checkout_mode:scenario==='wrong-mode'?'sandbox':'production',expires_at:new Date(Date.now()+(scenario==='expired'?-5000:scenario==='expiry-timer'?1800:60000)).toISOString(),coupon_state:scenario==='pending'?'pending':'eligible'}
   return r.fulfill({status:200,json:quote,headers})
  }
  if(p==='/api/billing/orders'){
   const order=r.request().postDataJSON();log.orders.push(order)
   if(scenario==='order-pending')return r.fulfill({status:409,json:{code:'PENDING_CHECKOUT',message:'A previous checkout is still open. Continue it or wait until it closes or expires before applying a coupon.'},headers})
   const result={payment_session_id:'synthetic-session',order_id:'synthetic-order',checkout_mode:'production',amount_paise:scenario==='wrong-order-price'?9900:order.coupon_code?100:order.plan_id==='yearly'?109900:9900}
   if(scenario==='old-normal'||scenario==='missing-order-price')delete result.amount_paise
   return r.fulfill({status:200,json:result,headers})
  }
  return r.fulfill({status:404,json:{message:'Unexpected mocked endpoint'},headers})
 });return {c,log}
}
async function run(scenario){
 const {c,log}=await context(scenario),p=await c.newPage(),errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 try{
  await p.goto(origin+'/dashboard/settings?tab=billing&business_id='+legacy.id,{waitUntil:'domcontentloaded'})
  const monthly=p.locator('input[name=billing-plan][value=monthly]'),yearly=p.locator('input[name=billing-plan][value=yearly]')
  await monthly.waitFor();await p.getByText(/Loading billing status/).waitFor({state:'hidden'})
  await (scenario==='yearly'?yearly:monthly).check()
  const coupon=p.locator('#billing-coupon'),pay1=p.getByRole('button',{name:'Pay ₹1 for 30 days'}),pay99=p.getByRole('button',{name:'Pay ₹99/month'}),blocked=p.getByRole('button',{name:'Apply coupon before paying'})
  if(scenario==='disabled'){assert.equal(await coupon.count(),0);assert.equal(await pay1.count(),0)}
  else if(['normal','old-normal','yearly'].includes(scenario)){
   const pay=scenario==='yearly'?p.getByRole('button',{name:'Pay ₹1099/year'}):pay99
   if(scenario==='yearly')assert.equal(await coupon.count(),0)
   assert.ok(await pay.isEnabled());await pay.click();await p.waitForFunction(()=>window.__checkoutCalls.length===1)
   assert.deepEqual(log.orders,[{business_id:legacy.id,plan_id:scenario==='yearly'?'yearly':'monthly',checkout_version:3,expected_paid_until:null}])
  } else {
   await coupon.fill(code);assert.ok(await blocked.isDisabled())
   await p.getByRole('button',{name:'Apply',exact:true}).click()
   await p.waitForTimeout(50)
   if(['stale-input','stale-scope','stale-plan'].includes(scenario)){
    if(scenario==='stale-input')await coupon.fill('DIFFERENT-CODE')
    if(scenario==='stale-scope'){await p.locator('#billing-business').selectOption(normal.id);await monthly.check()}
    if(scenario==='stale-plan'){await yearly.check();await monthly.check()}
    await delay(1300);assert.equal(await pay1.count(),0)
    if(scenario==='stale-input')assert.ok(await blocked.isDisabled())
    else assert.equal(await coupon.inputValue(),'')
   }else if(scenario==='previous-pending'){
    await p.getByRole('alert').filter({hasText:'A previous checkout is still open'}).waitFor()
    assert.ok(await blocked.isDisabled());assert.equal(await pay99.count(),0);assert.equal(await pay1.count(),0)
   }else if(['used','launch-expired'].includes(scenario)){
    await p.getByRole('alert').filter({hasText:scenario==='used'?'already been redeemed':'24-hour launch offer has expired'}).waitFor();
    assert.ok(await blocked.isDisabled());assert.equal(await pay1.count(),0)
   }else if(['invalid','wrong-scope','wrong-plan','wrong-price','wrong-currency','wrong-mode','expired'].includes(scenario)){
    await p.getByRole('alert').filter({hasText:'Coupon unavailable'}).waitFor()
    assert.ok(await blocked.isDisabled());assert.equal(await pay99.count(),0);assert.equal(await pay1.count(),0)
   }else{
    await pay1.waitFor();assert.ok(await pay1.isEnabled())
    await p.getByText(scenario==='pending'?'Your original launch checkout is reserved.':'Limited launch offer.',{exact:false}).waitFor()
    assert.deepEqual(log.quotes,[{business_id:legacy.id,plan_id:'monthly',coupon_code:code}])
    if(scenario==='expiry-timer'){
      await p.getByText('Coupon quote expired.',{exact:false}).waitFor({timeout:4000});assert.ok(await blocked.isDisabled());assert.equal(await pay99.count(),0)
    }else if(scenario==='remove'){
      await p.getByRole('button',{name:'Remove coupon'}).click();assert.ok(await pay99.isEnabled());assert.equal(await pay1.count(),0)
    }else{
      if(scenario==='valid')await p.screenshot({path:'launch-campaign-mobile-synthetic.png',fullPage:true})
      await pay1.click()
      assert.deepEqual(log.orders,[{business_id:legacy.id,plan_id:'monthly',checkout_version:3,expected_paid_until:null,coupon_code:code}])
      if(scenario==='order-pending'){
       await p.getByRole('alert').filter({hasText:'A previous checkout is still open'}).waitFor()
       assert.ok(await blocked.isDisabled());assert.equal(await pay99.count(),0);assert.equal(await pay1.count(),0);assert.equal(await p.evaluate(()=>window.__checkoutCalls.length),0)
      }else if(['wrong-order-price','missing-order-price'].includes(scenario)){
       await p.getByRole('alert').filter({hasText:'Checkout is unavailable'}).waitFor();assert.equal(await p.evaluate(()=>window.__checkoutCalls.length),0)
      }else await p.waitForFunction(()=>window.__checkoutCalls.length===1)
    }
   }
  }
  assert.equal(errors.length,0,errors.join(';'));assert.equal(log.outside.length,0,JSON.stringify(log.outside));assert.ok(log.auth.every(x=>x==='Bearer smoke-access-token'))
  if(!['normal','old-normal','yearly','valid','pending','wrong-order-price','missing-order-price','order-pending'].includes(scenario))assert.equal(log.orders.length,0)
  records.push(scenario);console.log('PASS',scenario)
 }finally{await c.close()}
}
try{
 for(let i=0;i<50;i++){try{if((await fetch(origin)).ok)break}catch{};await delay(300)}
 browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true})
 for(const s of ['valid','pending','normal','yearly','used','launch-expired','wrong-price','expiry-timer','previous-pending','order-pending'])await run(s)
 console.log('COUPON BROWSER TESTS PASSED',records.length)
}finally{await browser?.close();server.kill()}
