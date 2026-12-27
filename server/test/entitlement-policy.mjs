import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
const env={NODE_ENV:'production',PAYMENTS_PROVIDER:'cashfree',CASHFREE_ENV:'production',CASHFREE_PRODUCTION_APP_ID:'synthetic',CASHFREE_PRODUCTION_SECRET_KEY:'synthetic-secret',CASHFREE_RECOVERY_ENABLED:'true',CLIENT_URL:'https://client.invalid',API_BASE_URL:'https://api.invalid',CASHFREE_PRODUCTION_CLIENT_ORIGIN:'https://client.invalid',CASHFREE_PRODUCTION_API_ORIGIN:'https://api.invalid',SUPABASE_URL:'https://db.invalid',CASHFREE_PRODUCTION_DB_ORIGIN:'https://db.invalid'}
globalThis.entitlementFixture={env}
registerHooks({load(url,ctx,next){if(url.includes('/server/src/')&&url.endsWith('.js')) return {shortCircuit:true,format:'module',source:'const process=globalThis.entitlementFixture;\n'+readFileSync(new URL(url),'utf8')};return next(url,ctx)}})
globalThis.fetch=()=>{throw Error('network forbidden')}
const {trialDeadline,evaluateEntitlement,accessDecision,enforcementActive,enforcementRequested,TRIAL_MS,DAY_MS,PUBLIC_SESSION_DRAIN_MS}=await import('../src/services/entitlements.js')
const now=Date.parse('2026-10-26T00:00:00Z'),iso=t=>new Date(t).toISOString()
let target=true,marker=true
const db={rpc:async(name,scope)=>{assert.match(scope.p_scope,/^production:[a-f0-9]{64}$/);assert.equal(scope.p_origin,'https://db.invalid');return {data:name==='cf_target_ok'?target:name==='cf_production_checkout_ok'?marker:false,error:null}}}
const trial={subscription_status:'trial',trial_ends_at:iso(now),paid_until:null}
const legacy={subscription_status:'trial',trial_ends_at:null,paid_until:null}
const paid={subscription_status:'active',subscription_plan:'monthly',trial_ends_at:iso(now-DAY_MS),paid_until:iso(now)}
assert.equal(Date.parse(trialDeadline('2026-10-25T01:30:00+02:00'))-Date.parse('2026-10-25T01:30:00+02:00'),7*DAY_MS);assert.equal(TRIAL_MS,7*DAY_MS);assert.throws(()=>trialDeadline(null))
assert.equal(evaluateEntitlement(trial,now-1).eligible,true);assert.equal(evaluateEntitlement(trial,now).eligible,false);assert.equal(evaluateEntitlement({...trial,subscription_status:'grace'},now).eligible,false)
assert.equal(evaluateEntitlement(legacy,now).kind,'unknown');assert.equal(evaluateEntitlement(paid,now).status,'grace');assert.equal(evaluateEntitlement(paid,now,{strictPaid:true}).eligible,false);assert.equal(evaluateEntitlement(paid,now-1,{strictPaid:true}).eligible,true)
console.log('PASS exact timezone-independent seven days, millisecond boundary, trial no grace, unknown legacy, legitimate paid grace and strict cutoff')
assert.equal(enforcementRequested(),false);assert.equal((await accessDecision(db,legacy,{now})).allowed,true)
env.ENFORCE_TRIAL_LOCK='true';env.TRIAL_LOCK_ROLLOUT_APPROVED='true'
assert.equal(await enforcementActive(db),false)
env.CASHFREE_PRODUCTION_CHECKOUT_ENABLED='true';target=false;assert.equal(await enforcementActive(db),false);target=true;marker=false;assert.equal(await enforcementActive(db),false);assert.equal((await accessDecision(db,trial,{now})).allowed,true)
marker=true;assert.equal(await enforcementActive(db),true)
assert.equal((await accessDecision(db,trial,{now})).allowed,false);assert.equal((await accessDecision(db,legacy,{now})).allowed,false);assert.equal((await accessDecision(db,{...trial,trial_ends_at:iso(now+1)},{now})).allowed,true)
console.log('PASS default-off, explicit approval and verified production checkout/DB markers, active and expired trial')
assert.equal((await accessDecision(db,paid,{now})).allowed,true);env.ENFORCE_PAID_EXPIRY_STRICT='true'
assert.equal((await accessDecision(db,paid,{now})).allowed,false);assert.equal((await accessDecision(db,{...paid,paid_until:iso(now+1)},{now})).allowed,true)
marker=false;assert.equal((await accessDecision(db,paid,{now})).allowed,true);marker=true
console.log('PASS independent strict paid expiration, prior paid grace preserved if checkout unavailable')
assert.equal((await accessDecision(db,trial,{now,publicReview:true})).allowed,true)
env.ENFORCE_PUBLIC_REVIEW_TRIAL_LOCK='true';assert.equal((await accessDecision(db,trial,{now,publicReview:true})).allowed,false)
assert.equal((await accessDecision(db,trial,{now,publicReview:true,sessionCreatedAt:iso(now-PUBLIC_SESSION_DRAIN_MS+1)})).allowed,true)
assert.equal((await accessDecision(db,trial,{now,publicReview:true,sessionCreatedAt:iso(now-PUBLIC_SESSION_DRAIN_MS)})).allowed,false)
assert.equal((await accessDecision(db,trial,{now,publicReview:true,sessionCreatedAt:iso(now+1)})).allowed,false)
console.log('PASS separate public switch, exactly bounded existing session drain, future timestamps fail closed')