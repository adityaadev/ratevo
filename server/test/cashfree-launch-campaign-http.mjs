import {Readable} from 'node:stream'
import assert from 'node:assert/strict'
import {createHash,createHmac,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'

// Run with Node 24+ and an existing PGlite module directory as the optional argument.
// One embedded connection exercises overlapping handlers, not independent DB sessions.
const {PGlite}=createRequire(resolve(process.argv[2] || import.meta.dirname, 'package.json'))('@electric-sql/pglite')
process.chdir(fileURLToPath(new URL('../../',import.meta.url)))
const load=path=>import(pathToFileURL(resolve('server/src',path)))
const owner=randomUUID(),business=randomUUID(),owner2=randomUUID(),business2=randomUUID(),secret='in-memory-signature-fixture'
const client={auth:{}}
globalThis.billingFixture={client,env:{
  PAYMENTS_PROVIDER:'cashfree',RATEVO_COUPONS_ENABLED:'true',CASHFREE_ENV:'sandbox',CLIENT_URL:'https://test.invalid,https://other.invalid',
  API_BASE_URL:'https://backend.invalid/',SUPABASE_URL:'https://db.invalid',CASHFREE_SANDBOX_DB_ORIGIN:'https://db.invalid',NODE_ENV:'test',
  CASHFREE_APP_ID:'fixture', CASHFREE_SECRET_KEY:secret
}}
registerHooks({load(url,ctx,next){
  if(url.endsWith('/config/supabase.js')) return {shortCircuit:true,format:'module',
    source:'export const supabase=()=>globalThis.billingFixture.client'}
  if(url.endsWith('/services/email.js')) return {shortCircuit:true,format:'module',
    source:'export function sendPaymentReceiptEmail(){throw Error("unexpected receipt")}'}
  if(url.includes('/server/src/') && url.split('?')[0].endsWith('.js')) return {shortCircuit:true,format:'module',
    source:'const process=globalThis.billingFixture;\n'+readFileSync(new URL(url),'utf8')}
  return next(url,ctx)
}})
const db=new PGlite()
const query=async (sql,...args)=>(await db.query(sql,args)).rows
const one=async (...args)=>(await query(...args))[0]
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${owner}'::uuid $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TABLE businesses(id uuid PRIMARY KEY,owner_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,name text,category text,address text,phone text,google_review_url text,slug text,trial_ends_at timestamptz,trial_used boolean,subscription_status text,subscription_plan text,paid_until timestamptz,updated_at timestamptz);
GRANT ALL ON businesses TO service_role, authenticated;
GRANT UPDATE(paid_until,subscription_status,subscription_plan,trial_used,trial_ends_at) ON businesses TO authenticated;
INSERT INTO auth.users VALUES ('${owner}'),('${owner2}');
INSERT INTO businesses(id,owner_id,name,phone,subscription_status,trial_used,trial_ends_at) VALUES ('${business}','${owner}','QA','+91 9999999999','trial',true,now()-interval '1 day'), ('${business2}','${owner2}','QA2','+91 9999999999','trial',true,now()-interval '1 day');`)
const sql=readFileSync('database/migrations/005_cashfree_safe_fulfillment.sql','utf8')
await db.exec(sql)
await db.exec(sql)
const recoverySql=readFileSync('database/migrations/006_cashfree_recovery.sql','utf8')
await db.exec(recoverySql)
await db.exec(recoverySql)
await db.exec(readFileSync('database/migrations/007_cashfree_production_gate.sql','utf8'))
await db.exec(readFileSync('database/migrations/008_cashfree_pilot_coupon.sql','utf8'))
await db.exec(readFileSync('database/migrations/011_ratevo_launch_coupon.sql','utf8'))
await query("insert into cashfree_launch_campaigns(code_hash,starts_at,expires_at) select $1,t,t+interval '24 hours' from (select clock_timestamp() t) seed",createHash('sha256').update('RATEVO100').digest('hex'))
const seedCode='pilot_fixture_single_use_AQ75zvko',expiredCode='pilot_fixture_expired_z95QmT'
await query("insert into cashfree_pilot_coupons(code_hash,expires_at) values ($1,now()+interval '1 day')",createHash('sha256').update(seedCode).digest('hex'))
await query("insert into cashfree_pilot_coupons(code_hash,created_at,expires_at) values ($1,now()-interval '2 days',now()-interval '1 day')",createHash('sha256').update(expiredCode).digest('hex'))
const scope='sandbox:'+createHash('sha256').update('fixture').digest('hex')
await query("insert into cashfree_target(scope,origin) values ($1,'https://db.invalid')",scope)
await db.exec("INSERT INTO cashfree_sandbox_target VALUES ('https://db.invalid')")
await db.exec('SET ROLE authenticated')
for(const cmd of ["SELECT * FROM cashfree_settlements","SELECT close_cashfree_order(\'o\',\'EXPIRED\')","SELECT * FROM cashfree_sandbox_target","SELECT reserve_cashfree_order(null,null,null,null,null,null)","UPDATE businesses SET paid_until=now()", "UPDATE businesses SET trial_used=false","SELECT finalize_cashfree_payment('x',1,'INR',null)","SELECT * FROM webhook_events","UPDATE payments SET status='paid'","UPDATE billing_subscriptions SET status='active'"]) await assert.rejects(query(cmd),/permission denied/)
await query("UPDATE businesses SET name='QA'")
console.log('PASS migration rerun, grants, service-only RPC')
await db.exec('RESET ROLE; SET ROLE service_role')
client.auth.getUser=async token=>({data:{user:{id:[owner,owner2].includes(token)?token:randomUUID(),email:'test@example.invalid'}}})
client.rpc=async (name,params)=>{
  assert.match(name,/^[a-z_]+$/)
  const args=Object.keys(params).map((key,i)=>{
    assert.match(key,/^p_[a-z_]+$/)
    return key+' => $'+(i+1)
  })
  const values=Object.values(params).map(v=>Array.isArray(v)?JSON.stringify(v):v)
  return {data:(await one('select '+name+'('+args.join(',')+') as result',...values)).result}
}
client.from=table=>{
 const filters=[],values=[]
 let action='select * from '+table
 const add=x=>{values.push(x);return '$'+values.length}
 const run=(suffix='')=>query(action+(filters.length?' where '+filters.join(' and '):'')+suffix,...values)
 return {
 select(){return this},eq(k,v){filters.push(k+'='+add(v));return this},
 async maybeSingle(){return {data:(await run(' returning *'))[0]}},
 async single(){return {data:(await run())[0]}},
 update(row){action='update '+table+' set '+Object.entries(row).map(([k,v])=>k+'='+add(v)).join(',');return this},
 then(ok,fail){return run().then(data=>ok({data}),fail)},
 async insert(row,extra=''){await query('insert into '+table+' ('+Object.keys(row)+') values ('+Object.values(row).map(add)+')'+extra,...values);return {}},
 upsert(row){return this.insert(row,' on conflict (idempotency_key) do nothing')}
 }}
// Invoke Express handlers in memory. No listeners, credential files or external clients.
const {rawBodyParser,attachRawBody}=await load('middleware/rawBodyParser.js')
const jsonParser=createRequire(resolve('server/package.json'))('express').json()
const parse=(middleware,req)=>new Promise((ok,fail)=>middleware(req,{},error=>error ? fail(error) : ok()))
const router = (await load('routes/billing.js')).default
const call = async (path, body, token=owner, headers={}) => {
  const url = new URL('/'+path,'https://test.invalid')
  const method = body ? 'post' : 'get'
  const {route} = router.stack.find(layer => layer.route?.path === url.pathname && layer.route.methods[method])
  const req = Object.assign(Readable.from([]),{body,query:Object.fromEntries(url.searchParams),
    headers:{...headers,...(token && {authorization:'Bearer '+token})}})
  if (path==='webhook') {
    delete req.body
    const bytes=Buffer.from(body)
    req._read=()=>{}
    req.push(bytes.subarray(0,17))
    req.push(bytes.subarray(17))
    req.push(null)
    req.headers['content-type']='application/json; charset=utf-8'
    req.headers['content-length']=String(bytes.length)
    await parse(rawBodyParser,req)
    await parse(attachRawBody,req)
    await parse(jsonParser,req)
    assert.deepEqual(req.rawBody,bytes)
  }
  return new Promise((resolve,reject) => {
    let status=200, index=0
    const send = value => resolve({status,json:async()=>value})
    const res = {set(){return this},status(code){status=code;return this},json:send,send}
    const next = err => {
      if (err) return reject(err)
      Promise.resolve(route.stack[index++].handle(req,res,next)).catch(reject)
    }
    next()
  })
}
let order, gatewayStatus='ACTIVE', amount=99, attemptId=123, mode='ok'
const posts=[]
global.fetch=async (url,opts)=>{
  assert.ok(url.startsWith('https://sandbox.cashfree.com/pg/orders'))
  if(opts.method==='POST'){
    order=JSON.parse(opts.body)
    posts.push([order.order_id, opts.headers['x-idempotency-key']])
    assert.equal(order.order_amount,amount)
    assert.ok(Number.isFinite(Date.parse(order.order_expiry_time)))
    assert.equal(order.customer_details.customer_phone,'9999999999')
    assert.equal(order.order_meta.notify_url,'https://backend.invalid/api/billing/webhook')
    assert.ok(order.order_meta.return_url.endsWith('business_id='+business))
    assert.equal((await one('select status from billing_subscriptions where cashfree_order_id=$1',order.order_id)).status,'pending')
    if(mode==='timeout') throw Error('mock timeout')
    if(['reject','retry-reject'].includes(mode)) return Response.json({}, {status:422})
  } else {
    if(['missing','retry-reject'].includes(mode) || !order) return Response.json({}, {status:404})
    if(url.endsWith('/payments') && mode==='multi') return Response.json(['multi-A','multi-B'].map(cf_payment_id=>({
      cf_payment_id,order_id:order.order_id,payment_status:'SUCCESS',payment_amount:amount,payment_currency:'INR'
    })))
    if(url.endsWith('/payments')) return Response.json(attemptId ? [{
      order_id:order.order_id,cf_payment_id:attemptId,payment_status:'SUCCESS',
      payment_amount:amount,payment_currency:'INR'
    }] : [])
    assert.ok(url.endsWith('/'+order.order_id))
  }
  return Response.json({order_id:order.order_id,order_currency:'INR',order_status:gatewayStatus,
    order_amount:amount,payment_session_id:'mock'})
}

try {
 const code='Ratevo100', wrong='pilot_fixture_wrong_code_u98F3kB'
 const form={expected_paid_until:null,checkout_version:3,business_id:business,plan_id:'monthly'}
 const quoteForm={business_id:business,plan_id:'monthly',coupon_code:code}
 const quote=body=>call('coupon/quote',body)
 const hash=createHash('sha256').update('RATEVO100').digest('hex')
 const coupon=async()=>({claimed_order_id:(await one('select order_id from cashfree_launch_claims where code_hash=$1 and owner_id=$2',hash,owner))?.order_id ?? null})
 const verify=()=>call('verify?business_id='+business+'&order_id='+order.order_id)
 const hook=(paymentAmount=amount,paymentId=attemptId)=>{
  const raw=JSON.stringify({type:'PAYMENT_SUCCESS_WEBHOOK',data:{order:{order_id:order.order_id},payment:{payment_status:'SUCCESS',payment_amount:paymentAmount,payment_currency:'INR',cf_payment_id:paymentId}}},null,2)
  const ts=String(Date.now()), signature=createHmac('sha256',secret).update(ts+raw).digest('base64')
  return call('webhook',raw,null,{'x-webhook-timestamp':ts,'x-webhook-signature':signature})
 }
 assert.equal((await call('coupon/quote',quoteForm,null)).status,401)
 assert.equal((await call('coupon/quote',quoteForm,'other')).status,409)
 assert.equal((await quote({...quoteForm,coupon_code:wrong})).status,409)
 assert.equal((await quote({...quoteForm,plan_id:'yearly'})).status,400)
 assert.equal((await quote({...quoteForm,coupon_code:'RATEVO101'})).status,400)
 assert.equal((await quote({...quoteForm,coupon_code:'ratevo100'})).status,200)
 assert.equal((await quote({...quoteForm,coupon_code:'pilot_fixture_expired_z95QmT'})).status,409)
 assert.equal((await call('orders',{...form,coupon_code:wrong})).status,409)
 assert.equal((await call('orders',{...form,plan_id:'yearly',coupon_code:code})).status,409)
 assert.equal(posts.length,0)
 const eligible=await (await quote(quoteForm)).json()
 assert.equal(eligible.amount_paise,100);assert.equal(eligible.coupon_state,'eligible')
 assert.equal(eligible.business_id,business);assert.equal(eligible.plan_id,'monthly')
 assert.equal(eligible.checkout_mode,'sandbox')
 assert.equal((await coupon()).claimed_order_id,null)
 console.log('PASS quote auth/ownership, wrong/expired/monthly-only code, no quote claim')
 // Existing ordinary checkout cannot be converted or forcibly closed.
 const ordinary=await (await call('orders',{...form,amount:1})).json()
 assert.equal(ordinary.amount_paise,9900);assert.equal(order.order_amount,99)
 const pending=await quote(quoteForm);assert.equal(pending.status,409)
 assert.equal((await pending.json()).code,'PENDING_CHECKOUT')
 const conflict=await call('orders',{...form,coupon_code:code});assert.equal(conflict.status,409)
 assert.equal((await conflict.json()).code,'PENDING_CHECKOUT')
 assert.equal((await coupon()).claimed_order_id,null);assert.equal(posts.length,1)
 assert.equal((await one('select status from payments where cashfree_order_id=$1',order.order_id)).status,'pending')
 console.log('PASS ordinary live pending order retained; no coupon claim, no new gateway POST')
 // Simulate verified gateway expiry, then use the coupon.
 gatewayStatus='EXPIRED';attemptId=null
 assert.equal((await verify()).status,200)
 assert.equal((await one('select status from payments where cashfree_order_id=$1',order.order_id)).status,'failed')
 gatewayStatus='ACTIVE';order=null;amount=1;attemptId=418
 const discounted={...form,coupon_code:code,amount:999}
 const first=await call('orders',discounted);assert.equal(first.status,200)
 const issued=await first.json();assert.equal(issued.amount_paise,100);assert.equal(order.order_amount,1)
 assert.equal((await coupon()).claimed_order_id,issued.order_id)
 const pay=await one('select * from payments where cashfree_order_id=$1',order.order_id)
 assert.equal(pay.amount_paise,100)
 assert.equal((await one('select amount_paise from billing_subscriptions where cashfree_order_id=$1',order.order_id)).amount_paise,100)
 const resumed=await (await call('orders',{...discounted,coupon_code:'RATEVO100'})).json()
 assert.equal(resumed.order_id,issued.order_id);assert.equal(resumed.amount_paise,100)
 assert.equal((await (await quote(quoteForm)).json()).coupon_state,'pending')
 assert.equal(posts.length,2)
 assert.equal((await call('orders',form)).status,409)
 assert.equal((await call('coupon/quote',{...quoteForm,business_id:business2},owner2)).status,200)
 console.log('PASS ₹1 immutable reservation, same claim resumes, ordinary mismatch/cross-owner rejected')
 // No webhook can fulfil an order with mismatched gateway or payment amounts.
 gatewayStatus='PAID';amount=99
 assert.equal((await verify()).status,400)
 assert.equal((await hook(1)).status,500)
 amount=1
 assert.equal((await hook(99)).status,400)
 assert.equal((await one('select paid_until from businesses where id=$1',business)).paid_until,null)
 assert.equal((await hook(1)).status,200)
 const paid=await one('select paid_until,subscription_plan from businesses where id=$1',business)
 assert.equal(paid.subscription_plan,'monthly')
 assert.ok(Math.abs((paid.paid_until-Date.now())/86400000-30)<.001)
 assert.equal((await one('select amount_paise,disposition from cashfree_settlements where payment_id=$1',String(attemptId))).amount_paise,100)
 assert.equal((await hook(1)).status,200)
 assert.deepEqual(await one('select paid_until,subscription_plan from businesses where id=$1',business),paid)
 assert.equal((await quote(quoteForm)).status,409)
 assert.equal((await call('orders',{...discounted,expected_paid_until:paid.paid_until.toISOString()})).status,409)
 assert.equal(posts.length,2)
 console.log('PASS wrong order/wrong payment rejected, verified ₹1 grants one 30-day term, replay cannot grant again')
 // Exact receipt amount follows the stored accepted transaction.
 await db.exec(`RESET ROLE; CREATE TABLE profiles(id uuid,email text); INSERT INTO profiles VALUES ('${owner}','qa@example.invalid'); GRANT SELECT ON profiles TO service_role; SET ROLE service_role;`)
 const {deliverReceipt}=await load('routes/billing.js')
 let receiptCount=0
 const payment=await one('select * from payments where cashfree_order_id=$1',issued.order_id)
 await deliverReceipt(client,async data=>{receiptCount++;assert.equal(data.amountPaise,100);assert.equal(data.planId,'monthly');return {success:true,emailId:'synthetic'}},String(attemptId),issued.order_id,payment,business)
 assert.equal(receiptCount,1)
 // Feature off blocks new coupons but leaves verification available.
 globalThis.billingFixture.env.RATEVO_COUPONS_ENABLED='false'
 assert.equal((await quote(quoteForm)).status,404)
 assert.equal((await call('orders',{...discounted,expected_paid_until:paid.paid_until.toISOString()})).status,409)
 assert.equal((await verify()).status,200)
 console.log('PASS exact ₹1 receipt and disable flag does not prevent recovery')
 // The migration may be applied/rerun with a nonempty production history. It
 // must not change any existing payment, entitlement, settlement or claim.
 const before={payments:await query('select * from payments order by id'),businesses:await query('select * from businesses order by id'),settlements:await query('select * from cashfree_settlements order by payment_id'),coupons:await query('select * from cashfree_pilot_coupons order by code_hash'),claims:await query('select * from cashfree_launch_claims order by order_id')}
 await db.exec('RESET ROLE')
 const migration=readFileSync('database/migrations/011_ratevo_launch_coupon.sql','utf8')
 await db.exec(migration.replace(/COMMIT;\s*$/,'ROLLBACK;'))
 await db.exec(migration)
 await db.exec('SET ROLE service_role')
 assert.deepEqual({payments:await query('select * from payments order by id'),businesses:await query('select * from businesses order by id'),settlements:await query('select * from cashfree_settlements order by payment_id'),coupons:await query('select * from cashfree_pilot_coupons order by code_hash'),claims:await query('select * from cashfree_launch_claims order by order_id')},before)
 console.log('PASS rollback-only rehearsal and migration rerun on nonempty payment history preserve all rows')

} finally { await db.close() }
