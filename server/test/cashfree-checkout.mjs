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
const owner=randomUUID(),business=randomUUID(),secret='in-memory-signature-fixture'
const client={auth:{}}
globalThis.billingFixture={client,env:{
  PAYMENTS_PROVIDER:'cashfree',CASHFREE_ENV:'sandbox',CLIENT_URL:'https://test.invalid,https://other.invalid',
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
INSERT INTO auth.users VALUES ('${owner}');
INSERT INTO businesses(id,owner_id,name,phone,subscription_status,trial_used,trial_ends_at) VALUES ('${business}','${owner}','QA','+91 9999999999','trial',true,now()-interval '1 day');`)
const sql=readFileSync('database/migrations/005_cashfree_safe_fulfillment.sql','utf8')
await db.exec(sql)
await db.exec(sql)
const recoverySql=readFileSync('database/migrations/006_cashfree_recovery.sql','utf8')
await db.exec(recoverySql)
await db.exec(recoverySql)
const scope='sandbox:'+createHash('sha256').update('fixture').digest('hex')
await query("insert into cashfree_target(scope,origin) values ($1,'https://db.invalid')",scope)
await db.exec("INSERT INTO cashfree_sandbox_target VALUES ('https://db.invalid')")
await db.exec('SET ROLE authenticated')
for(const cmd of ["SELECT * FROM cashfree_settlements","SELECT close_cashfree_order(\'o\',\'EXPIRED\')","SELECT * FROM cashfree_sandbox_target","SELECT reserve_cashfree_order(null,null,null,null,null,null)","UPDATE businesses SET paid_until=now()", "UPDATE businesses SET trial_used=false","SELECT finalize_cashfree_payment('x',1,'INR',null)","SELECT * FROM webhook_events","UPDATE payments SET status='paid'","UPDATE billing_subscriptions SET status='active'"]) await assert.rejects(query(cmd),/permission denied/)
await query("UPDATE businesses SET name='QA'")
console.log('PASS migration rerun, grants, service-only RPC')
await db.exec('RESET ROLE; SET ROLE service_role')
client.auth.getUser=async token=>({data:{user:{id:token===owner?owner:randomUUID(),email:'test@example.invalid'}}})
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

try{
 for(const path of ['orders','initialize-trial','status','payments','subscriptions','verify'])assert.equal((await call(path,['orders','initialize-trial'].includes(path)?{}:undefined,null)).status,401)
 const form={expected_paid_until:null,checkout_version:3,business_id:business,plan_id:'monthly',amount:1}
 assert.equal((await call('orders',{...form,checkout_version:undefined})).status,409)
 assert.equal((await call('orders',form,'other')).status,404)
 assert.equal((await call('orders',{...form,plan_id:'bad'})).status,400)
 assert.equal((await (await call('status?business_id='+business)).json()).is_expired,true)
 assert.equal((await call('orders',{...form,expected_paid_until:undefined})).status,409)
 const race=await Promise.all(Array.from({length:8},()=>call('orders',form)))
 assert.ok(race.some(r=>r.status===200))
 for(const r of race) {
   assert.ok([200,409].includes(r.status))
   if(r.status===200) assert.equal((await r.json()).order_id,order.order_id)
 }
 assert.equal(posts.length,1)
 assert.equal((await query('select id from payments')).length,1)
 assert.equal((await query('select id from billing_subscriptions')).length,1)
 assert.equal((await call('orders',{...form,plan_id:'yearly'})).status,409)
 assert.equal((await (await call('orders',form)).json()).checkout_mode,'sandbox')
 assert.equal(posts.length,1)
 console.log('PASS concurrent checkout, cross-plan conflict, same pending session')
 const verify='verify?business_id='+business+'&order_id='+order.order_id
 assert.equal((await call(verify,undefined,'other')).status,404)
 assert.equal((await (await call(verify)).json()).verified,false)
 console.log('PASS route auth, owner, expired trial, server pricing, tracked session and pending return')
 const hook=(status='SUCCESS',tamper=false)=>{
 const raw=JSON.stringify({type:'PAYMENT_'+status+'_WEBHOOK',data:{order:{order_id:order.order_id},payment:{payment_status:status,payment_amount:99,payment_currency:'INR',cf_payment_id:123}}},null,2)
 const ts=String(Date.now())
 const signature=createHmac('sha256',secret).update(ts+raw).digest('base64')
 return call('webhook',raw+(tamper?' ':''),null,{'x-webhook-timestamp':ts,'x-webhook-signature':signature})}
 assert.equal((await hook('SUCCESS',true)).status,401)
 assert.equal((await hook('FAILED')).status,200)
 assert.equal((await hook()).status,500)
 gatewayStatus='PAID';amount=1
 assert.equal((await call(verify)).status,400)
 assert.equal((await hook()).status,500)
 assert.equal((await one('select paid_until from businesses')).paid_until,null)
 console.log('PASS tampered, failed, unpaid, wrong amount do not fulfil')
 amount=99
 attemptId=null
 await assert.rejects(call(verify),/uniquely confirmed/)
 attemptId=999
 assert.equal((await hook()).status,500)
 assert.equal((await one('select paid_until from businesses')).paid_until,null)
 attemptId=123
 for(const r of await Promise.all([call(verify),hook(),hook()]))assert.equal(r.status,200)
 assert.equal((await call('orders',form)).status,409)
 assert.equal(posts.length,1)
 const paid=await one('select paid_until from businesses')
 assert.ok(Math.abs((paid.paid_until-Date.now())/86400000-30)<0.001)
 assert.equal((await hook()).status,200)
 assert.deepEqual(await one('select paid_until from businesses'),paid)
 assert.equal((await one('select cashfree_payment_id from payments')).cashfree_payment_id,'123')
 assert.equal((await query('select * from webhook_events where processed')).length,2)
 console.log('PASS retry, duplicate, poll/webhook overlap and exactly one 30-day grant')
 await query("insert into payments(business_id,owner_id,cashfree_order_id,plan_id,amount_paise,status) values ($1,$2,'next','yearly',109900,'pending')",business,owner)
 await assert.rejects(query("select finalize_cashfree_payment('next',109900,'INR',null)"),/Missing payment ID/)
 await assert.rejects(query("select finalize_cashfree_payment('next',109900,'INR','123')"),/duplicate/)
 assert.deepEqual(await one('select paid_until from businesses'),paid)
 await query("select finalize_cashfree_payment('next',109900,'INR','456')")
 assert.equal(((await one('select paid_until from businesses')).paid_until-paid.paid_until)/86400000,365)
 console.log('PASS rollback on reused transaction, 365-day extension')
 const current=await one('select paid_until::text as expiry from businesses')
 const renewal={...form,plan_id:'yearly',expected_paid_until:current.expiry}
 assert.equal((await call('orders',{...renewal,plan_id:'monthly'})).status,409)
 amount=1099
 gatewayStatus='ACTIVE'
 mode='timeout'
 await assert.rejects(call('orders',renewal),/mock timeout/)
 const original=posts.at(-1)
 const deadline=order.order_expiry_time
 mode='missing'
 assert.equal((await call('orders',renewal)).status,409)
 assert.equal(posts.length,2)
 await query("update payments set create_claim_until=now()-interval '1 second' where status='pending'")
 assert.equal((await call('orders',renewal)).status,200)
 assert.deepEqual(posts.at(-1),original)
 assert.equal(order.order_expiry_time,deadline)
 mode='ok'
 assert.equal((await call('orders',renewal)).status,200)
 assert.equal(posts.length,3)
 gatewayStatus='EXPIRED';attemptId=null
 assert.equal((await call('orders',renewal)).status,409)
 assert.equal((await one('select status from billing_subscriptions where cashfree_order_id=$1',order.order_id)).status,'cancelled')
 console.log('PASS timeout, claim expiry, stable order/key, expired order cleanup')
 gatewayStatus='ACTIVE'
 mode='reject'
 await assert.rejects(call('orders',renewal),/422/)
 assert.equal((await one('select status from payments where cashfree_order_id=$1',order.order_id)).status,'failed')
 mode='timeout'
 await assert.rejects(call('orders',renewal),/mock timeout/)
 const lost=posts.at(-1)
 mode='ok'
 gatewayStatus='PAID'
 attemptId=789
 assert.equal((await call('orders',renewal)).status,409)
 assert.equal((await call('orders',renewal)).status,409)
 assert.deepEqual(posts.at(-1),lost)
 assert.equal(posts.length,5)
 const final=await one('select paid_until from businesses')
 assert.equal((final.paid_until-paid.paid_until)/86400000,730)
 assert.equal((await query("select id from payments where status='paid'")).length,3)
 await testBoundary()
 await testRecovery()
 await testSettlement()
 await testReceipts()
 const {testAutonomous}=await import('./cashfree-recovery.mjs')
 await testAutonomous({db,one,query,client,load,scope,call})
 globalThis.billingFixture.env.NODE_ENV='production'
 assert.equal((await call('orders',form)).status,404)
 console.log('PASS rejection, lost paid response, stale replay, legitimate yearly renewal, sandbox gate')
}finally{await db.close()}

await testUpgrade()

async function testBoundary() {
  const fixture=globalThis.billingFixture.env
  const bytes=Buffer.from('{"amount": 99.00, "note":"₹"}\n')
  const sign=key=>createHmac('sha256',key).update('123').update(bytes).digest('base64')
  const policy=await load('config/cashfree.js')
  assert.equal(policy.verifyCashfreeWebhookSignature(bytes,sign(secret),'123'),true)
  fixture.CASHFREE_WEBHOOK_SECRET='isolated-webhook-fixture'
  const dedicated=await import(pathToFileURL(resolve('server/src/config/cashfree.js')).href+'?dedicated')
  assert.equal(dedicated.verifyCashfreeWebhookSignature(bytes,sign(secret),'123'),false)
  assert.equal(dedicated.verifyCashfreeWebhookSignature(bytes,sign(fixture.CASHFREE_WEBHOOK_SECRET),'123'),true)
  fixture.CASHFREE_WEBHOOK_SECRET=''
  const empty=await import(pathToFileURL(resolve('server/src/config/cashfree.js')).href+'?empty')
  assert.equal(empty.verifyCashfreeWebhookSignature(bytes,sign(secret),'123'),false)
  delete fixture.CASHFREE_WEBHOOK_SECRET
  assert.equal((await signed('synthetic','invalid','wrong-fixture')).status,401)
  assert.equal((await call('checkout?payment_session_id=mock&order_id=test')).status,410)
  const origin=fixture.CASHFREE_SANDBOX_DB_ORIGIN
  delete fixture.CASHFREE_SANDBOX_DB_ORIGIN
  assert.equal(policy.checkoutEnabled(),false)
  fixture.CASHFREE_SANDBOX_DB_ORIGIN='https://alias.invalid'
  fixture.SUPABASE_URL='https://alias.invalid'
  assert.equal((await call('orders',{})).status,404)
  fixture.CASHFREE_SANDBOX_DB_ORIGIN=fixture.SUPABASE_URL=origin
  console.log('PASS Express raw bytes, fallback, dedicated and empty webhook secrets, sandbox origin and marker, legacy redirect disabled')
}

async function testRecovery() {
  const snapshot=(await one('select paid_until::text as expiry from businesses where id=$1',business)).expiry
  const form={business_id:business,plan_id:'yearly',checkout_version:3,expected_paid_until:snapshot}
  const switchPlan=()=>call('orders',{...form,plan_id:'monthly'})
  const count=posts.length
  mode='timeout';gatewayStatus='ACTIVE';attemptId=null
  await assert.rejects(call('orders',form),/mock timeout/)
  const id=order.order_id
  mode='missing'
  assert.equal((await switchPlan()).status,409)
  assert.equal(posts.length,count+1)
  await query("update payments set create_claim_until=now()-interval '1 minute' where cashfree_order_id=$1",id)
  mode='retry-reject'
  assert.equal((await call('orders',form)).status,409)
  assert.deepEqual(posts.at(-1),posts.at(-2))
  assert.equal((await switchPlan()).status,409)
  assert.equal((await one('select status from payments where cashfree_order_id=$1',id)).status,'pending')
  await query("update payments set gateway_expires_at=now()-interval '2 minutes',create_claim_until=now()-interval '1 minute' where cashfree_order_id=$1",id)
  assert.equal((await switchPlan()).status,409)
  assert.equal(posts.length,count+2)
  assert.equal((await call('orders',form)).status,409)
  assert.equal((await one('select status from payments where cashfree_order_id=$1',id)).status,'pending')
  assert.equal((await one("select close_cashfree_order($1,'MISSING_AFTER_EXPIRY') as result",id)).result,false)
  assert.equal(posts.length,count+2)
  console.log('PASS missing after retry stays unresolved without replacement')
}
async function testSettlement() {
  const newBiz=async()=>{
    const id=randomUUID()
    await query('insert into businesses(id,owner_id,name) values ($1,$2,$3)',id,owner,'isolated')
    return id
  }
  const reserve=async(id,year=false)=>(await one(
    'select reserve_cashfree_order($1,$2,$3,$4,$5,null) as r',
    id,owner,year?'yearly':'monthly',year?109900:9900,'INR')).r.order_id
  const settle=async(id,txn,year=false)=>(await one(
    "select finalize_cashfree_payment($1,$2,'INR',$3) as r",id,year?109900:9900,txn)).r
  const close=async id=>(await one("select close_cashfree_order($1,'EXPIRED') as closed",id)).closed
  const read=async id=>one('select subscription_plan, paid_until from businesses where id=$1',id)
  const late=await newBiz()
  const original=await reserve(late)
  assert.equal(await close(original),true)
  // A real signed delivery while Get Order still reports EXPIRED.
  order={order_id:original}
  mode='ok'; amount=99; gatewayStatus='EXPIRED'; attemptId='late-id'
  assert.equal((await signed(original,attemptId)).status,200)
  const granted=await read(late)
  assert.equal(granted.subscription_plan,'monthly')
  assert.equal((await signed(original,attemptId)).status,200)
  assert.equal(await close(original),false)
  assert.deepEqual(await read(late),granted)
  assert.equal((await one('select status from billing_subscriptions where cashfree_order_id=$1',original)).status,'active')
  assert.equal((await one("select receipt_state from cashfree_settlements where payment_id='late-id'")).receipt_state,'pending')
  // Simulate losing the acknowledgement after a committed grant.
  await query("update webhook_events set processed=false where cashfree_payment_id='late-id'")
  assert.equal((await (await call('verify?business_id='+late+'&order_id='+original)).json()).verified,true)
  assert.equal((await one("select processed from webhook_events where cashfree_payment_id='late-id'")).processed,true)
  assert.deepEqual(await read(late),granted)
  for (const first of ['old','new']) {
    for(const yearly of [true,false]) {
      const id=await newBiz()
      const old=await reserve(id,!yearly)
      await close(old)
      const replacement=await reserve(id,yearly)
      const grant=()=>settle(replacement,'new-'+id,yearly)
      if(first==='new') await grant()
      const baseline=await read(id)
      const result=await settle(old,'old-'+id,!yearly)
      assert.equal(result.reconciliation_required,true)
      assert.equal((await settle(old,'old-'+id,!yearly)).already_processed,true)
      assert.deepEqual(await read(id),baseline)
      if(first==='old') await grant()
      assert.equal((await read(id)).subscription_plan,yearly?'yearly':'monthly')
      const ledger=await query('select disposition,reason from cashfree_settlements where business_id=$1 order by disposition',id)
      assert.deepEqual(ledger,[{disposition:'applied',reason:null},{disposition:'review',reason:'late_after_replacement'}])
      assert.equal(await close(replacement),false)
    }
  }
  console.log('PASS signed late success while expired, replay and poll recovery, both replacement plans in both settlement sequences')
  const multi=await newBiz()
  const multipleOrder=await reserve(multi)
  order={order_id:multipleOrder}
  gatewayStatus='PAID';attemptId='multi-A';mode='multi'
  assert.equal((await signed(multipleOrder,attemptId)).status,200)
  assert.equal((await signed(multipleOrder,'multi-B')).status,200)
  assert.equal((await query("select * from cashfree_settlements where business_id=$1 and disposition='review'",multi)).length,2)
  assert.equal((await read(multi)).paid_until,null)
  mode='ok'
  const rollback=await newBiz()
  const o=await reserve(rollback)
  await close(o)
  await db.exec(`RESET ROLE;
    CREATE FUNCTION qa_abort() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END; $$;
    CREATE TRIGGER qa_abort BEFORE UPDATE ON billing_subscriptions FOR EACH ROW EXECUTE FUNCTION qa_abort();
    SET ROLE service_role;`)
  await assert.rejects(settle(o,'rollback'),/synthetic rollback/)
  assert.equal((await read(rollback)).paid_until,null)
  assert.equal((await query("select * from cashfree_settlements where payment_id='rollback'")).length,0)
  assert.equal((await one("select status from payments where business_id=$1",rollback)).status,'failed')
  await db.exec('RESET ROLE; DROP TRIGGER qa_abort ON billing_subscriptions; SET ROLE service_role')
  await settle(o,'rollback')
  const before=await read(rollback)
  assert.equal((await settle(o,'second-real-payment')).reconciliation_required,true)
  assert.equal((await settle(o,'second-real-payment')).already_processed,true)
  assert.deepEqual(await read(rollback),before)
  assert.equal((await query('select * from cashfree_settlements where business_id=$1',rollback)).length,2)
  const raceBiz=await newBiz()
  const raced=await reserve(raceBiz)
  await Promise.all([close(raced),settle(raced,'race'),close(raced),settle(raced,'race')])
  assert.equal((await read(raceBiz)).subscription_plan,'monthly')
  assert.equal((await query("select * from cashfree_settlements where payment_id='race'")).length,1)
  console.log('PASS rollback and retry, second transaction on one order, overlapping closure and settlement')
}
async function signed(id,paymentId,key=secret) {
  const raw=JSON.stringify({type:'PAYMENT_SUCCESS_WEBHOOK',note:'₹ synthetic',data:{order:{order_id:id},
    payment:{payment_status:'SUCCESS',payment_amount:99,payment_currency:'INR',cf_payment_id:paymentId}}},null,2)+'\n'
  const ts=String(Date.now())
  return call('webhook',raw,null,{'x-webhook-timestamp':ts,
    'x-webhook-signature':createHmac('sha256',key).update(ts+raw).digest('base64')})
}
// Exercise the actual 003 -> 004 -> 005 upgrade, not just an empty schema.
async function testUpgrade() {
  const legacy = new PGlite()
  const rows = async sql => (await legacy.query(sql)).rows
  try {
    await legacy.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${owner}'::uuid $$;
      CREATE TABLE businesses(id uuid PRIMARY KEY,owner_id uuid,name text,category text,address text,
        google_review_url text,slug text,updated_at timestamptz);
      GRANT ALL ON businesses TO authenticated,service_role;
      INSERT INTO auth.users VALUES ('${owner}');
      INSERT INTO businesses(id,owner_id,name)
        SELECT gen_random_uuid(),'${owner}',label FROM unnest(ARRAY['single','multiple','paid','matched','wrong','collision']) label;`)
    for (const name of ['003_add_billing_fields','004_add_payments_webhook_tables']) {
      await legacy.exec(readFileSync('database/migrations/'+name+'.sql','utf8'))
      const columns=await rows("select column_name from information_schema.columns where table_schema='public' and table_name='businesses' and column_name='phone'")
      if(name.startsWith('003')) {
        assert.equal(columns.length,0)
        await assert.rejects(legacy.exec(sql),e=>e.code==='42703' && /phone/.test(e.message))
        await legacy.exec('ROLLBACK')
      } else assert.equal(columns.length,1)
    }
    await legacy.exec(`
      INSERT INTO payments(business_id,owner_id,cashfree_order_id,plan_id,amount_paise,status,cashfree_payment_id)
        SELECT id,owner_id,name,'monthly',9900,
          CASE WHEN name IN ('paid','matched','collision') THEN 'paid' ELSE 'pending' END,
          CASE WHEN name IN ('paid','matched','collision') THEN name END FROM businesses;
      INSERT INTO payments(business_id,owner_id,cashfree_order_id,plan_id,amount_paise,status,cashfree_payment_id)
        SELECT id,owner_id,name||'2','yearly',109900,
          CASE WHEN name='multiple' THEN 'pending' ELSE 'paid' END,
          CASE WHEN name='collision' THEN name END FROM businesses WHERE name IN ('multiple','collision');
      INSERT INTO billing_subscriptions(business_id,cashfree_order_id,plan_id,amount_paise,status,cashfree_payment_id,paid_until)
        SELECT id,name,'monthly',CASE WHEN name='wrong' THEN 1 ELSE 9900 END,'active',name,now()+interval '10 days'
          FROM businesses WHERE name IN ('wrong','matched');`)
    const preflight=readFileSync('database/checks/cashfree_preflight.sql','utf8')
    const report=await legacy.exec(preflight)
    assert.equal(report[1].rows[0].row_count,2)
    assert.equal(report[2].rows[0].row_count,2)
    assert.equal(report[3].rows.filter(row=>row.action==='missing_subscription').length,6)
    const before=await rows('select * from businesses order by id')
    await legacy.exec(sql)
    await legacy.exec(sql)
    assert.deepEqual(await rows('select * from businesses order by id'),before)
    assert.equal((await rows("select status from billing_subscriptions where cashfree_order_id='single'"))[0].status,'pending')
    assert.equal((await rows("select * from payments where review_reason='historical_multiple_pending' and status='pending'")).length,2)
    assert.equal((await rows("select * from payments where review_reason='historical_duplicate_payment_id'")).length,2)
    assert.equal((await rows("select * from payments where review_reason='historical_inconsistent_record'")).length,2)
    assert.equal((await rows("select * from cashfree_settlements where disposition='historical'")).length,1)
    assert.equal((await rows("select reserve_cashfree_order(id,owner_id,'monthly',9900,'INR',null)->>'state' as state from businesses where name='multiple'"))[0].state,'review')
    for(const id of ['multiple','multiple2','paid','wrong']){
      const amount=id==='multiple2'?109900:9900
      const res=await rows(`select finalize_cashfree_payment('${id}',${amount},'INR','${id}') as result`)
      assert.equal(res[0].result.reconciliation_required,true)
    }
    assert.deepEqual(await rows('select * from businesses order by id'),before)
    await rows("select finalize_cashfree_payment('single',9900,'INR','single')")
    assert.equal((await rows("select * from businesses where paid_until is not null")).length,1)
    await legacy.exec(sql)
    assert.equal((await rows('select * from cashfree_settlements')).length,6)
    await legacy.exec(recoverySql)
    assert.equal((await rows("select * from cashfree_recovery where scope is null and escalation='unbound_history'")).length,8)
    console.log('PASS missing phone without 004 reproduces 42703. Actual 004 adds phone. Historical scope held.')
    console.log('PASS 003 -> 004 -> 005 upgrade, missing subscriptions, conflicting IDs and multiple pending, safe rerun')
  } finally { await legacy.close() }
}

async function testReceipts() {
  const {deliverReceipt}=await load('routes/billing.js')
  await db.exec(`RESET ROLE; CREATE TABLE profiles(id uuid,email text);
    INSERT INTO profiles VALUES ('${owner}','qa@example.invalid');
    GRANT SELECT ON profiles TO service_role; SET ROLE service_role;`)
  let sent=0
  const deliver=async(id,fn)=>{
    const payment=await one('select * from payments where cashfree_payment_id=$1',id)
    await deliverReceipt(client,fn,id,payment.cashfree_order_id,payment,payment.business_id)
  }
  const ok=async()=>{sent++;return {success:true,emailId:'synthetic'}}
  await Promise.all([deliver('123',ok),deliver('123',ok)])
  assert.equal(sent,1)
  await assert.rejects(deliver('456',async()=>{sent++;throw Error('uncertain delivery')}),/uncertain delivery/)
  await deliver('456',ok)
  assert.equal(sent,2)
  assert.equal((await one("select receipt_state from cashfree_settlements where payment_id='456'")).receipt_state,'uncertain')
  assert.equal((await one("select receipt_state from cashfree_settlements where payment_id='123'")).receipt_state,'sent')
  console.log('PASS synthetic receipt claim, no double delivery, uncertain outcome quarantined')
}
