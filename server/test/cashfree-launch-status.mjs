import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
const env={
 PAYMENTS_PROVIDER:'cashfree',NODE_ENV:'production',CASHFREE_ENV:'production',
 CASHFREE_PRODUCTION_APP_ID:'synthetic',CASHFREE_PRODUCTION_SECRET_KEY:'synthetic',
 CASHFREE_RECOVERY_ENABLED:'true',CASHFREE_PRODUCTION_CHECKOUT_ENABLED:'true',
 CLIENT_URL:'https://client.invalid',API_BASE_URL:'https://api.invalid',
 CASHFREE_PRODUCTION_CLIENT_ORIGIN:'https://client.invalid',CASHFREE_PRODUCTION_API_ORIGIN:'https://api.invalid',
 SUPABASE_URL:'https://db.invalid',CASHFREE_PRODUCTION_DB_ORIGIN:'https://db.invalid',
 RATEVO_COUPONS_ENABLED:'true',
}
let data=null,error=null,gate=true,reads=0
const expectedHash=createHash('sha256').update('RATEVO100').digest('hex')
const client={
 rpc:async name=>{assert.ok(['cf_target_ok','cf_production_checkout_ok'].includes(name));return {data:gate}},
 from:table=>{
  assert.equal(table,'cashfree_launch_campaigns');reads++
  return { select(fields){assert.equal(fields,'starts_at,expires_at');return this},
    eq(key,value){assert.equal(key,'code_hash');assert.equal(value,expectedHash);return this},
    maybeSingle:async()=>({data,error}) }
 }
}
globalThis.billingFixture={client,env}
registerHooks({load(url,ctx,next){
 if(url.endsWith('/config/supabase.js'))return {shortCircuit:true,format:'module',source:'export const supabase=()=>globalThis.billingFixture.client'}
 if(url.endsWith('/services/email.js'))return {shortCircuit:true,format:'module',source:'export function sendPaymentReceiptEmail(){throw Error("unexpected receipt")}'}
 if(url.includes('/server/src/')&&url.endsWith('.js'))return {shortCircuit:true,format:'module',source:'const process=globalThis.billingFixture;\n'+readFileSync(new URL(url),'utf8')}
 return next(url,ctx)
}})
const {default:router}=await import('../src/routes/billing.js')
const route=router.stack.find(x=>x.route?.path==='/launch-offer').route
assert.equal(route.stack.length,2) // dedicated public rate limiter + handler; no auth middleware
const call=async()=>{let payload;await route.stack.at(-1).handle({},{
 set(k,v){assert.equal(k,'Cache-Control');assert.equal(v,'no-store')},
 json(v){payload=v;return this}
});return payload}
const windowAt=offset=>{const t=Date.now()+offset;return {starts_at:new Date(t).toISOString(),expires_at:new Date(t+86400000).toISOString()}}
assert.deepEqual(await call(),{active:false})
data=windowAt(-3000)
const active=await call()
assert.equal(active.active,true);assert.equal(active.code,'RATEVO100');assert.equal(active.amountPaise,100)
assert.equal(active.regularAmountPaise,9900);assert.equal(active.days,30);assert.equal(active.currency,'INR')
assert.equal(active.expiresAt,data.expires_at);assert.ok(active.remainingMs>86385000&&active.remainingMs<86400000)
assert.deepEqual(Object.keys(active).sort(),['active','amountPaise','code','currency','days','expiresAt','regularAmountPaise','remainingMs'])
data=windowAt(-86401000);assert.deepEqual(await call(),{active:false})
data=windowAt(3000);assert.deepEqual(await call(),{active:false})
data={starts_at:'bad',expires_at:'bad'};assert.deepEqual(await call(),{active:false})
data=windowAt(-1000);data.expires_at=new Date(Date.now()+3000).toISOString();assert.deepEqual(await call(),{active:false})
data=windowAt(-1000);error=new Error('synthetic db outage');assert.deepEqual(await call(),{active:false});error=null
const before=reads;gate=false;assert.deepEqual(await call(),{active:false});assert.equal(reads,before);gate=true
env.RATEVO_COUPONS_ENABLED='false';assert.deepEqual(await call(),{active:false});assert.equal(reads,before)
env.RATEVO_COUPONS_ENABLED='true';env.CASHFREE_ENV='sandbox';assert.deepEqual(await call(),{active:false});assert.equal(reads,before)
console.log('PASS public launch status exact terms, no customer fields/auth, no-store, unseeded/future/expired/malformed/offline disabled gates, sandbox denied')
