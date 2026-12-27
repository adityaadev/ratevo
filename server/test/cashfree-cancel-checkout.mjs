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
const production=process.argv[3] === 'production'
const client={auth:{}}
globalThis.billingFixture={client,env:{
  PAYMENTS_PROVIDER:'cashfree',RATEVO_COUPONS_ENABLED:'true',CASHFREE_ENV:'sandbox',CLIENT_URL:'https://test.invalid,https://other.invalid',
  API_BASE_URL:'https://backend.invalid/',SUPABASE_URL:'https://db.invalid',CASHFREE_SANDBOX_DB_ORIGIN:'https://db.invalid',NODE_ENV:'test',
  CASHFREE_APP_ID:'fixture', CASHFREE_SECRET_KEY:secret
}}
if(production) Object.assign(globalThis.billingFixture.env,{
  CASHFREE_ENV:'production',NODE_ENV:'production',CASHFREE_PRODUCTION_APP_ID:'production-cancel-fixture',
  CASHFREE_PRODUCTION_SECRET_KEY:'synthetic-prod-cancel-secret',CASHFREE_PRODUCTION_DB_ORIGIN:'https://db.invalid',
  CASHFREE_RECOVERY_ENABLED:'true',CASHFREE_PRODUCTION_CHECKOUT_ENABLED:'true',
  CASHFREE_PRODUCTION_CLIENT_ORIGIN:'https://test.invalid',CASHFREE_PRODUCTION_API_ORIGIN:'https://backend.invalid'
})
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
const seedCode='pilot_fixture_single_use_AQ75zvko',expiredCode='pilot_fixture_expired_z95QmT'
await query("insert into cashfree_pilot_coupons(code_hash,expires_at) values ($1,now()+interval '1 day')",createHash('sha256').update(seedCode).digest('hex'))
await query("insert into cashfree_pilot_coupons(code_hash,created_at,expires_at) values ($1,now()-interval '2 days',now()-interval '1 day')",createHash('sha256').update(expiredCode).digest('hex'))
const scope=(production?'production:':'sandbox:')+createHash('sha256').update(production?'production-cancel-fixture':'fixture').digest('hex')
await query("insert into cashfree_target(scope,origin,production_checkout_authorized) values ($1,'https://db.invalid',$2)",scope,production)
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

const states=new Map(), gatewayCalls=[]
let failScope=false
const originalRPC=client.rpc
client.rpc=async(name,params)=>name==='cf_target_ok'&&failScope?{data:false}:originalRPC(name,params)
global.fetch=async (url,opts)=>{
 assert.ok(url.startsWith(production?'https://api.cashfree.com/pg/orders/':'https://sandbox.cashfree.com/pg/orders/'))
 assert.equal(opts.headers['x-client-id'],production?'production-cancel-fixture':'fixture')
 assert.equal(opts.headers['x-client-secret'],production?'synthetic-prod-cancel-secret':secret)
 assert.equal(opts.headers['x-api-version'],'2023-08-01')
 const path=new URL(url).pathname.split('/'),id=path[3],isAttempts=path[4]==='payments'
 const s=states.get(id)
 assert.ok(s,'unexpected gateway order')
 gatewayCalls.push({id,method:opts.method,attempts:isAttempts,key:opts.headers['x-idempotency-key']})
 if(opts.method==='PATCH'){
   assert.deepEqual(JSON.parse(opts.body),{order_status:'TERMINATED'})
   assert.match(opts.headers['x-idempotency-key'],/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$/)
   if(s.patchError==='timeout')throw Error('synthetic timeout')
   if(s.patchError)return Response.json({}, {status:s.patchError})
   if(s.patchTransition==='paid'){
    s.status='PAID';s.attempts=[{order_id:id,payment_status:'SUCCESS',payment_amount:s.amount,payment_currency:'INR',cf_payment_id:'pay-'+id}]
   } else if(s.patchTransition==='requested')s.status='TERMINATION_REQUESTED'
   else if(s.patchTransition!=='lie')s.status='TERMINATED'
   return Response.json({order_id:id,order_status:s.patchTransition==='lie'?'TERMINATED':s.status,order_amount:s.amount,order_currency:'INR'})
 }
 assert.equal(opts.method,'GET')
 if(s.getError)return Response.json({}, {status:s.getError})
 if(isAttempts){
   if(s.revokeAfterAttempts)failScope=true
   return Response.json(s.attempts)
 }
 return Response.json({order_id:s.wrongOrder?'wrong-order':id,order_amount:s.wrongAmount?0.01:s.amount,order_currency:s.wrongCurrency?'USD':'INR',order_status:s.status})
}
async function fixture(options={}){
 const id=randomUUID()
 await query("insert into businesses(id,owner_id,name,phone,subscription_status,trial_used,trial_ends_at) values ($1,$2,'Cancel QA','9999999999','trial',false,null)",id,owner)
 const r=options.coupon
  ?await one("select reserve_cashfree_coupon_order($1,$2,$3,null) as r",createHash('sha256').update(seedCode).digest('hex'),id,owner)
  :await one("select reserve_cashfree_order($1,$2,'monthly',9900,'INR',null) as r",id,owner)
 assert.equal(r.r.state,'pending')
 const orderId=r.r.order_id
 const s={status:'ACTIVE',amount:options.coupon?1:99,attempts:[],...options}
 states.set(orderId,s)
 const body={business_id:id,order_id:orderId}
 const dbPayment=()=>one('select * from payments where cashfree_order_id=$1',orderId)
 const patches=()=>gatewayCalls.filter(c=>c.id===orderId&&c.method==='PATCH')
 const callCancel=async(bodyOverride=body,token=owner)=>{
  const r=await call('cancel-order',bodyOverride,token)
  return {status:r.status,data:await r.json()}
 }
 const expect=async(expected,paymentStatus='pending',patchCount=0)=>{
  const r=await callCancel()
  assert.equal(r.status,200);assert.deepEqual(r.data,{outcome:expected,...body})
  assert.equal((await dbPayment()).status,paymentStatus);assert.equal(patches().length,patchCount)
  return r
 }
 return {id,orderId,s,body,dbPayment,patches,callCancel,expect}
}
const attempts=(f,status,extra={})=>[{order_id:f.orderId,payment_status:status,payment_amount:f.s.amount,payment_currency:'INR',cf_payment_id:'pay-'+f.orderId,...extra}]
try{
 let f=await fixture()
 assert.equal((await f.callCancel(f.body,null)).status,401)
 assert.equal((await f.callCancel(f.body,owner2)).status,404)
 assert.equal((await f.callCancel({...f.body,order_id:'wrong-order'})).status,404)
 assert.equal((await f.callCancel({...f.body,order_id:'../bad'})).status,400)
 assert.equal((await f.callCancel({...f.body,business_id:business2})).status,404)
 assert.equal(gatewayCalls.length,0)
 await f.expect('closed','failed',1)
 assert.equal((await f.dbPayment()).close_reason,'TERMINATED')
 await f.expect('closed','failed',1)
 console.log('PASS owner bound cancellation/invalid auth, ACTIVE→TERMINATED, repeat idempotent')

 f=await fixture({status:'EXPIRED'});await f.expect('closed','failed',0);assert.equal((await f.dbPayment()).close_reason,'EXPIRED')
 f=await fixture({status:'TERMINATED'});await f.expect('closed','failed',0)
 f=await fixture();f.s.attempts=attempts(f,'FAILED');await f.expect('closed','failed',1)
 console.log('PASS already-terminal and definitively failed attempts close safely')

 for(const status of ['PENDING','NOT_ATTEMPTED','UNKNOWN','SUCCESS']){
  f=await fixture();f.s.attempts=attempts(f,status);await f.expect('pending','pending',0)
 }
 f=await fixture({status:'TERMINATED'});f.s.attempts=attempts(f,'PENDING');await f.expect('pending','pending',0)
 f=await fixture({status:'PAID'});await f.expect('pending','pending',0)
 f=await fixture({status:'PAID'});f.s.attempts=attempts(f,'SUCCESS');await f.expect('paid','paid',0)
 assert.ok(Math.abs(((await one('select paid_until from businesses where id=$1',f.id)).paid_until-Date.now())/86400000-30)<.001)
 f=await fixture({patchTransition:'paid'});await f.expect('paid','paid',1)
 assert.ok((await f.dbPayment()).cashfree_payment_id)
 console.log('PASS in-flight/ambiguous no PATCH; paid existing or racing reconciles exactly once')

 for(const options of [{wrongOrder:true},{wrongAmount:true},{wrongCurrency:true}]){
  f=await fixture(options);await f.expect('review','pending',0)
 }
 for(const extra of [{order_id:'wrong-order'},{payment_amount:1},{payment_currency:'USD'}]){
  f=await fixture();f.s.attempts=attempts(f,'FAILED',extra);await f.expect('review','pending',0)
 }
 f=await fixture({attempts:{bad:true}});await f.expect('pending','pending',0)
 f=await fixture({getError:404});await f.expect('pending','pending',0)
 console.log('PASS mismatch, malformed attempts and missing gateway remain unclosed')

 for(const error of [409,429,'timeout']){
  f=await fixture({patchError:error});await f.expect('pending','pending',1);await f.expect('pending','pending',2)
  assert.equal(f.patches()[0].key,f.patches()[1].key)
  f.s.status='TERMINATED';await f.expect('closed','failed',2)
 }
 f=await fixture({patchTransition:'requested'});await f.expect('pending','pending',1);await f.expect('pending','pending',1)
 f.s.status='TERMINATED';await f.expect('closed','failed',1)
 f=await fixture({patchTransition:'lie'});await f.expect('pending','pending',1)
 console.log('PASS 409/429/timeout stable key, termination-requested and false terminal reply remain pending')

 f=await fixture({revokeAfterAttempts:true});await f.expect('review','pending',0);failScope=false
 f=await fixture();await db.exec('RESET ROLE');await query("update cashfree_recovery set scope=null where order_id=$1",f.orderId);await db.exec('SET ROLE service_role');await f.expect('review','pending',0)
 f=await fixture();await db.exec('RESET ROLE');await query("update payments set review_reason='manual_review' where cashfree_order_id=$1",f.orderId);await db.exec('SET ROLE service_role');await f.expect('review','pending',0)
 f=await fixture();await db.exec('RESET ROLE');await query("update cashfree_recovery set escalation='mismatch' where order_id=$1",f.orderId);await db.exec('SET ROLE service_role');await f.expect('review','pending',0)
 console.log('PASS stale scope, unbound merchant/held review/worker escalation prevent mutation')

 f=await fixture({coupon:true});await f.expect('closed','failed',1)
 const hash=createHash('sha256').update(seedCode).digest('hex')
 const claimed=await one('select claimed_order_id from cashfree_pilot_coupons where code_hash=$1',hash)
 assert.equal(claimed.claimed_order_id,f.orderId)
 const retry=await one("select reserve_cashfree_coupon_order($1,$2,$3,null) as r",hash,f.id,owner)
 assert.equal(retry.r.state,'unavailable')
 const newOrder=await one("select reserve_cashfree_order($1,$2,'monthly',9900,'INR',null) as r",f.id,owner)
 assert.equal(newOrder.r.state,'pending')
 assert.notEqual(newOrder.r.order_id,f.orderId)
 console.log('PASS coupon cancelled without release/reuse, standard new checkout possible only after verified closure')
 if(production){
  const policy=await load('config/cashfree.js')
  f=await fixture()
  const before=gatewayCalls.length
  await assert.rejects(policy.terminateCashfreeOrder(f.orderId,async()=>false),/not independently authorized/)
  assert.equal(gatewayCalls.length,before)
  await db.exec('RESET ROLE');await query("update cashfree_target set production_checkout_authorized=false");await db.exec('SET ROLE service_role')
  globalThis.billingFixture.env.CASHFREE_PRODUCTION_CHECKOUT_ENABLED='false'
  await f.expect('closed','failed',1)
  assert.equal((await f.dbPayment()).close_reason,'TERMINATED')
  console.log('PASS production dedicated credentials, explicit scoped authorization, cancellation still works with new checkout OFF')
 }
}finally{await db.close()}
