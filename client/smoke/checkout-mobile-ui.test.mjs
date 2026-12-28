import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

test('billing mobile recovery leaves coupon applied and never creates order before saving', {timeout:90000}, async () => {
  Object.assign(process.env,{ VITE_API_URL:'http://127.0.0.1:4001',VITE_CLIENT_URL:'http://127.0.0.1:5194',VITE_SUPABASE_URL:'https://smoke.supabase.co',VITE_SUPABASE_ANON_KEY:'smoke-anon-key',VITE_BILLING_UI_ENABLED:'true',VITE_PAYMENTS_PROVIDER:'cashfree',VITE_CASHFREE_RESULT_VERIFICATION_ENABLED:'true',VITE_CASHFREE_ENV:'production',VITE_CASHFREE_PRODUCTION_CHECKOUT_ENABLED:'true' })
  const server=await createServer({server:{host:'127.0.0.1',port:5194,strictPort:true}})
  await server.listen()
  let browser
  try {
    browser=await chromium.launch({channel:'chrome',headless:true})
    for (const [width,initialPhone] of [[390,null],[1280,'9876543210']]) {
      const page=await browser.newPage({viewport:{width,height:900}})
      const business={id:'smoke-business',owner_id:'smoke-user',name:'Smoke Test Business',category:'Local business',slug:'demo',phone:initialPhone}
      let orders=0,saves=0
      await page.addInitScript(() => {
        const now=Math.floor(Date.now()/1000)
        localStorage.setItem('sb-smoke-auth-token',JSON.stringify({access_token:'smoke-access-token',token_type:'bearer',expires_in:3600,expires_at:now+3600,refresh_token:'smoke-refresh-token',user:{id:'smoke-user',email:'smoke@example.test',app_metadata:{provider:'email'},user_metadata:{},aud:'authenticated',created_at:new Date().toISOString()}}))
      })
      await page.route('**/*',async route=>{
        const u=new URL(route.request().url()); const p=u.pathname
        if(u.origin==='http://127.0.0.1:5194') return route.continue()
        if(u.origin!=='http://127.0.0.1:4001') return route.abort()
        let body={}
        if(p==='/api/business') body=[business]
        else if(p==='/api/business/smoke-business'&&route.request().method()==='PUT'){saves++;business.phone=route.request().postDataJSON().phone;body=business}
        else if(p==='/api/billing/status') body={business_id:business.id,subscription_status:'trial',plan_kind:'trial',paid_until:null,trial_ends_at:new Date(Date.now()+86400000).toISOString(),checkout_enabled:true,checkout_mode:'production',access_eligible:true,is_trial:true,remaining_ms:86400000,server_time:new Date().toISOString()}
        else if(p==='/api/billing/payments') body={payments:[]}
        else if(p==='/api/billing/coupon/quote') body={business_id:business.id,plan_id:'monthly',currency:'INR',amount_paise:100,expires_at:new Date(Date.now()+86400000).toISOString(),coupon_state:'eligible',checkout_mode:'production'}
        else if(p==='/api/billing/orders'){orders++;body={message:'Test only: no actual payment'};return route.fulfill({status:409,json:body,headers:{'Access-Control-Allow-Origin':'*'}})}
        return route.fulfill({status:200,json:body,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type','Access-Control-Allow-Methods':'GET,POST,PUT,OPTIONS'}})
      })
      await page.goto('http://127.0.0.1:5194/dashboard/settings?tab=billing')
      await page.locator('input[value="monthly"]').check({timeout:25000})
      await page.locator('#billing-coupon').fill('RATEVO100')
      await page.getByRole('button',{name:'Apply',exact:true}).click()
      await page.getByText('Coupon applied:',{exact:false}).waitFor()
      if(!initialPhone){
        await page.getByText('Mobile number for payment',{exact:true}).waitFor()
        assert.equal(await page.locator('#checkout-mobile').evaluate(el => !!(el.compareDocumentPosition(document.querySelector('#billing-coupon')) & Node.DOCUMENT_POSITION_FOLLOWING)),true)
        assert.equal(await page.getByRole('button',{name:'Save mobile number to continue'}).isDisabled(),true)
        assert.equal(orders,0)
        await page.locator('#checkout-mobile').fill('123')
        assert.equal(await page.getByRole('button',{name:'Save number'}).isDisabled(),true)
        await page.locator('#checkout-mobile').fill('+91 98765-43210')
        await page.getByRole('button',{name:'Save number'}).click()
        await page.getByText('Mobile number saved.',{exact:false}).waitFor()
        assert.equal(saves,1);assert.equal(business.phone,'9876543210')
      } else assert.equal(await page.locator('#checkout-mobile').count(),0)
      await page.getByRole('button',{name:'Pay ₹1 for 30 days',exact:true}).waitFor()
      assert.equal(await page.getByRole('button',{name:'Pay ₹1 for 30 days',exact:true}).isEnabled(),true)
      assert.equal(orders,0)
      await page.close()
    }
  } finally {await browser?.close();await server.close()}
})
