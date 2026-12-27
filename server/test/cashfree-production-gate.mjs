import {Readable} from 'node:stream'
import assert from 'node:assert/strict'
import {createHash, randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createRequire, registerHooks} from 'node:module'
import {pathToFileURL, fileURLToPath} from 'node:url'
import {resolve} from 'node:path'

// Entire gateway is synthetic; no network listeners, actual secrets, or dotenv.
const {PGlite}=createRequire(resolve(process.argv[2] || import.meta.dirname,'package.json'))('@electric-sql/pglite')
process.chdir(fileURLToPath(new URL('../../',import.meta.url)))
const owner=randomUUID(), business=randomUUID(), secret='synthetic-do-not-use'
const client={auth:{}}, env={
  PAYMENTS_PROVIDER:'cashfree', NODE_ENV:'production', CASHFREE_ENV:'production',
  CASHFREE_PRODUCTION_APP_ID:'production-mock-fixture', CASHFREE_PRODUCTION_SECRET_KEY:secret,
  CASHFREE_RECOVERY_ENABLED:'true', CLIENT_URL:'https://client.invalid', API_BASE_URL:'https://api.invalid',
  CASHFREE_PRODUCTION_CLIENT_ORIGIN:'https://client.invalid', CASHFREE_PRODUCTION_API_ORIGIN:'https://api.invalid',
  SUPABASE_URL:'https://db.invalid', CASHFREE_PRODUCTION_DB_ORIGIN:'https://db.invalid'
}
globalThis.billingFixture={client,env}
registerHooks({load(url,ctx,next){
  if(url.endsWith('/config/supabase.js')) return {shortCircuit:true,format:'module',source:'export const supabase=()=>globalThis.billingFixture.client'}
  if(url.endsWith('/services/email.js')) return {shortCircuit:true,format:'module',source:'export function sendPaymentReceiptEmail(){throw Error("unexpected receipt")}'}
  if(url.includes('/server/src/')&&url.split('?')[0].endsWith('.js'))return {shortCircuit:true,format:'module',source:'const process=globalThis.billingFixture;\n'+readFileSync(new URL(url),'utf8')}
  return next(url,ctx)
}})
const load=p=>import(pathToFileURL(resolve('server/src',p)))
const db=new PGlite(), query=async(sql,...args)=>(await db.query(sql,args)).rows, one=async(...a)=>(await query(...a))[0]
const admin=async(sql,...args)=>{await db.exec('RESET ROLE');try{return await query(sql,...args)}finally{await db.exec('SET ROLE service_role')}}
let posts=0, reads=0, order, gatewayPaid=false
globalThis.fetch=async(url,opts)=>{
  // This fixture never invokes a real gateway; even unexpected destinations throw.
  assert.ok(url.startsWith('https://api.cashfree.com/pg/orders'))
  assert.equal(opts.headers['x-client-id'],env.CASHFREE_PRODUCTION_APP_ID)
  assert.equal(opts.headers['x-client-secret'],env.CASHFREE_PRODUCTION_SECRET_KEY)
  if(opts.method==='POST'){
    posts++;order=JSON.parse(opts.body)
    assert.equal(order.order_amount,99);assert.equal(order.order_currency,'INR')
    assert.equal(order.order_meta.return_url,'https://client.invalid/billing/result?order_id='+order.order_id+'&business_id='+business)
    assert.equal(order.order_meta.notify_url,'https://api.invalid/api/billing/webhook')
    assert.ok(opts.headers['x-idempotency-key'])
    return Response.json({...order,order_status:'ACTIVE',payment_session_id:'synthetic-session'})
  }
  assert.equal(opts.method,'GET');reads++
  if(url.endsWith('/payments'))return Response.json(gatewayPaid?[{order_id:order.order_id,cf_payment_id:'synthetic-txn',payment_status:'SUCCESS',payment_amount:99,payment_currency:'INR'}]:[])
  return Response.json({...order,order_status:gatewayPaid?'PAID':'ACTIVE',payment_session_id:'synthetic-session'})
}
try {
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
 CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${owner}'::uuid $$;
 GRANT USAGE ON SCHEMA auth TO authenticated;
 CREATE TABLE businesses(id uuid PRIMARY KEY,owner_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,name text,category text,address text,phone text,google_review_url text,slug text,trial_ends_at timestamptz,trial_used boolean,subscription_status text,subscription_plan text,paid_until timestamptz,updated_at timestamptz);
 GRANT ALL ON businesses TO service_role,authenticated;
 GRANT UPDATE(paid_until,subscription_status,subscription_plan,trial_used,trial_ends_at) ON businesses TO authenticated;
 INSERT INTO auth.users VALUES ('${owner}');
 INSERT INTO businesses(id,owner_id,name,phone,subscription_status,trial_used,trial_ends_at)
 VALUES ('${business}','${owner}','Synthetic QA','9999999999','trial',true,now()-interval '1 day');`)
 for(const file of ['005_cashfree_safe_fulfillment.sql','006_cashfree_recovery.sql','007_cashfree_production_gate.sql','007_cashfree_production_gate.sql'])await db.exec(readFileSync('database/migrations/'+file,'utf8'))
 const scope='production:'+createHash('sha256').update(env.CASHFREE_PRODUCTION_APP_ID).digest('hex')
 await query("INSERT INTO cashfree_target(scope,origin) VALUES($1,$2)",scope,env.SUPABASE_URL)
 await db.exec('SET ROLE authenticated')
 await assert.rejects(query("select cf_production_checkout_ok($1,$2)",scope,env.SUPABASE_URL),/permission denied/)
 await db.exec('RESET ROLE; SET ROLE service_role')
 await assert.rejects(query('UPDATE cashfree_target SET production_checkout_authorized=true'),/permission denied/)
 assert.equal((await one('select cf_target_ok($1,$2) as ok',scope,env.SUPABASE_URL)).ok,true)
 assert.equal((await one('select cf_production_checkout_ok($1,$2) as ok',scope,env.SUPABASE_URL)).ok,false)
 await assert.rejects(query("select reserve_cashfree_order($1,$2,'monthly',9900,'INR',null)",business,owner),/Production checkout not independently authorized/)
 assert.equal((await one('select count(*)::int as n from payments')).n,0)
 console.log('PASS default false marker, no direct reservation, least privilege, migration rerun')
 client.auth.getUser=async()=>({data:{user:{id:owner,email:'qa@example.invalid'}}})
 client.rpc=async(name,params)=>{
   const args=Object.keys(params).map((key,i)=>{assert.match(key,/^p_[a-z_]+$/);return key+' => $'+(i+1)})
   try{return {data:(await one('select '+name+'('+args.join(',')+') as result',...Object.values(params))).result}}
   catch(error){return {error}}
 }
 client.from=table=>{let filters=[],values=[],action='select * from '+table;const add=x=>{values.push(x);return '$'+values.length};const run=(suffix='')=>query(action+(filters.length?' where '+filters.join(' and '):'')+suffix,...values)
 return {select(){return this},eq(k,v){filters.push(k+'='+add(v));return this},async single(){return {data:(await run())[0]}},async maybeSingle(){return {data:(await run(' returning *'))[0]}},
 update(row){action='update '+table+' set '+Object.entries(row).map(([k,v])=>k+'='+add(v)).join(',');return this},then(ok,fail){return run().then(data=>ok({data}),fail)}}}
 const policy=await load('config/cashfree.js')
 const {default:router,billingAvailable}=await load('routes/billing.js')
 const {verifiedScope,reconcileTick}=await load('services/cashfreeReconciliation.js')
 const call=(name,body)=>{
  const url=new URL('/'+name,'https://api.invalid'),method=body?'post':'get'
  const route=router.stack.find(x=>x.route?.path===url.pathname&&x.route.methods[method]).route
  const req=Object.assign(Readable.from([]),{body,query:Object.fromEntries(url.searchParams),headers:{authorization:'Bearer '+owner}})
  return new Promise((ok,fail)=>{let i=0,status=200;const send=value=>ok({status,value});const res={set(){return this},status(v){status=v;return this},json:send,send};const next=e=>e?fail(e):Promise.resolve(route.stack[i++].handle(req,res,next)).catch(fail);next()})
 }
 const form={business_id:business,plan_id:'monthly',checkout_version:3,expected_paid_until:null}
 assert.equal(policy.checkoutEnabled(),false)
 assert.equal((await call('orders',form)).status,404)
 env.CASHFREE_PRODUCTION_CHECKOUT_ENABLED='true'
 assert.equal(policy.checkoutEnabled(),true)
 assert.equal(await billingAvailable(),false)
 assert.equal((await call('status?business_id='+business)).value.checkout_enabled,false)
 assert.equal((await call('status?business_id='+business)).value.checkout_mode,null)
 assert.equal((await call('orders',form)).status,404);assert.equal(posts,0)
 await assert.rejects(policy.createCashfreeOrder({}),/not independently authorized/)
 await admin('update cashfree_target set production_checkout_authorized=true')
 for(const flag of ['CASHFREE_PRODUCTION_CHECKOUT_ENABLED','CASHFREE_RECOVERY_ENABLED','CASHFREE_PRODUCTION_DB_ORIGIN','CASHFREE_PRODUCTION_CLIENT_ORIGIN','CASHFREE_PRODUCTION_API_ORIGIN']){
   const saved=env[flag];delete env[flag];assert.equal(await billingAvailable(),false,flag);assert.equal((await call('orders',form)).status,404);env[flag]=saved
 }
 const originalOrigin=env.CLIENT_URL;env.CLIENT_URL='http://client.invalid';assert.equal(await billingAvailable(),false);env.CLIENT_URL=originalOrigin
 const originalDb=env.SUPABASE_URL;env.SUPABASE_URL=env.CASHFREE_PRODUCTION_DB_ORIGIN='https://alias.invalid';assert.equal(await billingAvailable(),false);env.SUPABASE_URL=env.CASHFREE_PRODUCTION_DB_ORIGIN=originalDb
 assert.equal(posts,0);assert.equal(await billingAvailable(),true)
 assert.equal((await call('status?business_id='+business)).value.checkout_mode,'production')
 console.log('PASS explicit runtime switch, origin mismatch/HTTP, independent DB marker, direct-call guard')
 const invalid=await call('orders',{...form,plan_id:'unknown'})
 assert.equal(invalid.status,400);assert.equal(posts,0);assert.ok(invalid.value.errors)
 console.log('PASS Zod4 invalid enabled checkout rejected before gateway/DB reservation')
 const result=await call('orders',form)
 assert.equal(result.status,200);assert.equal(result.value.checkout_mode,'production');assert.equal(result.value.payment_session_id,'synthetic-session')
 assert.equal(posts,1);assert.equal((await one('select count(*)::int as n from payments')).n,1)
 assert.equal((await one('select scope from cashfree_recovery where order_id=$1',order.order_id)).scope,scope)
 console.log('PASS verified mock production create binds order to correct merchant and price once')
 await admin('update cashfree_target set production_checkout_authorized=false')
 assert.equal((await call('orders',form)).status,404);assert.equal(posts,1)
 assert.ok(await verifiedScope(client,order.order_id))
 gatewayPaid=true
 await admin("update cashfree_recovery set due_at=now()-interval '1 minute' where order_id=$1",order.order_id)
 const recovered=await reconcileTick(client,1)
 assert.equal(recovered.claimed,1);assert.equal(recovered.applied,1);assert.equal(recovered.failed,0)
 assert.equal(posts,1);assert.equal((await one('select count(*)::int as n from cashfree_settlements')).n,1)
 console.log('PASS production worker uses only dedicated merchant headers and recovers a prior order with checkout marker OFF')
 const verify='verify?business_id='+business+'&order_id='+order.order_id
 assert.equal((await call(verify)).value.verified,true)
 const expiry=(await one('select paid_until from businesses where id=$1',business)).paid_until
 assert.equal((await call(verify)).value.verified,true)
 assert.deepEqual((await one('select paid_until from businesses where id=$1',business)).paid_until,expiry)
 assert.equal((await one('select count(*)::int as n from cashfree_settlements')).n,1)
 assert.equal((await one('select receipt_state from cashfree_settlements')).receipt_state,'pending')
 assert.equal(posts,1);assert.ok(reads>=2)
 console.log('PASS revocation stops new checkout, existing order recovers exactly once, receipt remains off')
}finally{await db.close()}
