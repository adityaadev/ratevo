import test from 'node:test'
import assert from 'node:assert/strict'
import { createProductionCredentialProbe } from '../src/services/cashfreeProductionCredentialProbe.js'
const prod = { NODE_ENV:'production',PAYMENTS_PROVIDER:'manual',CASHFREE_PRODUCTION_CREDENTIAL_PROBE:'true',
  CASHFREE_PRODUCTION_APP_ID:'synthetic-prod-app',CASHFREE_PRODUCTION_SECRET_KEY:'synthetic-prod-secret',
  CASHFREE_APP_ID:'fake-sandbox-app',CASHFREE_SECRET_KEY:'fake-sandbox-secret' }
const expected = () => new Response(JSON.stringify({code:'order_not_found',message:'private data never logged'}),{status:404})
const rejected = () => new Response('do not log',{status:401})
function fixture(env, replies=[]) {
  const calls=[], logs=[]
  const probe=createProductionCredentialProbe({env,nonce:()=> 'a'.repeat(32),
    request:async (...a)=> { calls.push(a); const f=replies.shift(); if (!f) throw new Error('unexpected request'); return f() },
    log:(...a)=> logs.push(a)})
  return {probe,calls,logs}
}
test('flag off or unsafe runtime gates: zero outgoing requests',async()=>{
  for (const e of [{CASHFREE_PRODUCTION_CREDENTIAL_PROBE:'false'},{NODE_ENV:'development'},
    {CASHFREE_ENV:'production'},{CASHFREE_PRODUCTION_CHECKOUT_ENABLED:'true'},{CASHFREE_RECOVERY_ENABLED:'true'},
    {CASHFREE_RECOVERY_HTTP_ENABLED:'true'},{ENFORCE_TRIAL_LOCK:'true'},{ENFORCE_PAID_EXPIRY_STRICT:'true'},
    {ENFORCE_PUBLIC_REVIEW_TRIAL_LOCK:'true'},{CASHFREE_PRODUCTION_RECEIPTS_ENABLED:'true'}]){
    const f=fixture({...prod,...e});await f.probe();assert.equal(f.calls.length,0)
  }
})
test('no fallback to sandbox or whitespace-trimmed keys',async()=>{
  for (const e of [{CASHFREE_PRODUCTION_APP_ID:''},{CASHFREE_PRODUCTION_SECRET_KEY:undefined},{CASHFREE_PRODUCTION_SECRET_KEY:' synthetic-prod-secret'}]){
    const f=fixture({...prod,...e}); assert.equal((await f.probe()).result,'missing_or_malformed_production_credentials');assert.equal(f.calls.length,0)
  }
})
test('exact production GET, sanitized once only, existing sandbox provider untouched',async()=>{
  const f=fixture({...prod,PAYMENTS_PROVIDER:'cashfree',CASHFREE_ENV:'sandbox'},[expected])
  assert.deepEqual(await f.probe(),{result:'documented_order_not_found',status:404})
  await f.probe()
  assert.equal(f.calls.length,1)
  for(const [url,opts] of f.calls){
    assert.equal(url,'https://api.cashfree.com/pg/orders/probe_'+'a'.repeat(32))
    assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error')
    assert.equal(opts.headers['x-api-version'],'2023-08-01');assert.equal(opts.body,undefined)
  }
  assert.equal(f.calls[0][1].headers['x-client-secret'],prod.CASHFREE_PRODUCTION_SECRET_KEY)
  assert.equal(f.logs.length,1);assert.doesNotMatch(JSON.stringify(f.logs),/synthetic-prod|private data|aaaaaaaa/)
})
test('explicit rejection not accepted, no second request',async()=>{
  const f=fixture(prod,[rejected]);assert.equal((await f.probe()).result,'credentials_rejected');assert.equal(f.calls.length,1)
})
test('unknown 404, 200, 429, 503, malformed or network errors stay inconclusive',async()=>{
  for(const [reply,outcome] of [[()=>new Response('bad json',{status:404}),'inconclusive_404'],
    [()=>new Response('no auth',{status:404}),'inconclusive_404'],
    [()=>new Response('private data',{status:200}),'inconclusive_status'],
    [()=>new Response('',{status:429}),'inconclusive_status'],
    [()=>new Response('',{status:503}),'inconclusive_status'],
    [()=>{throw new Error(prod.CASHFREE_PRODUCTION_SECRET_KEY)},'network_or_response_error']]){
    const f=fixture(prod,[reply]);assert.equal((await f.probe()).result,outcome);assert.equal(f.calls.length,1);assert.doesNotMatch(JSON.stringify(f.logs),/synthetic-prod|private data/)
  }
})
