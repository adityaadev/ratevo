import assert from 'node:assert/strict'
import {createHash, randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
const {PGlite}=createRequire(resolve(process.argv[2]||import.meta.dirname,'package.json'))('@electric-sql/pglite')
process.chdir(fileURLToPath(new URL('../../',import.meta.url)))
const db=new PGlite()
const q=async (sql,...args)=>(await db.query(sql,args)).rows
const one=async (...args)=>(await q(...args))[0]
const hash=s=>createHash('sha256').update(s).digest('hex')
const campaign=hash('RATEVO100'),expired=hash('expired-fixture')
const quote=async (code,b,o)=>(await one('select quote_cashfree_launch_coupon($1,$2,$3) v',code,b,o)).v
const reserve=async (code,b,o,deadline=null)=>(await one('select reserve_cashfree_launch_coupon_order($1,$2,$3,$4) v',code,b,o,deadline)).v
const normal=async (b,o,plan,amount)=>(await one("select reserve_cashfree_order($1,$2,$3,$4,'INR',null) v",b,o,plan,amount)).v
const count=async ()=>(await one('select count(*)::int n from cashfree_launch_claims where code_hash=$1',campaign)).n
const users=Array.from({length:107},()=>({o:randomUUID(),b:randomUUID()}))
const duplicate=randomUUID()
try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${users[0].o}'::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE businesses(id uuid PRIMARY KEY,owner_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,name text,category text,address text,phone text,google_review_url text,slug text,trial_ends_at timestamptz,trial_used boolean,subscription_status text,subscription_plan text,paid_until timestamptz,updated_at timestamptz,created_at timestamptz default now());
    ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
    GRANT ALL ON businesses TO service_role, authenticated;
    GRANT UPDATE(paid_until,subscription_status,subscription_plan,trial_used,trial_ends_at) ON businesses TO authenticated;`)
  for(const {b,o} of users){
    await q('insert into auth.users values($1)',o)
    await q("insert into businesses(id,owner_id,name,phone,subscription_status,trial_used) values($1,$2,'Synthetic QA','9999999999','trial',false)",b,o)
  }
  await q("insert into businesses(id,owner_id,name,phone,subscription_status,trial_used) values($1,$2,'Synthetic duplicate','9999999999','trial',false)",duplicate,users[0].o)
  for(const sql of ['005_cashfree_safe_fulfillment.sql','006_cashfree_recovery.sql','007_cashfree_production_gate.sql','008_cashfree_pilot_coupon.sql','009_legacy_trial_rollout.sql','010_security_hardening.sql','011_ratevo_launch_coupon.sql','011_ratevo_launch_coupon.sql']) await db.exec(readFileSync('database/migrations/'+sql,'utf8'))
  assert.equal((await one('select count(*)::int n from cashfree_launch_campaigns')).n,0)
  await q("insert into cashfree_target(scope,origin) values($1,'https://db.invalid')",'production:'+hash('fixture'))
  await q("insert into cashfree_launch_campaigns(code_hash,starts_at,expires_at) select $1,t,t+interval '24 hours' from (select clock_timestamp() t) launch",campaign)
  await q("insert into cashfree_launch_campaigns(code_hash,starts_at,expires_at) select $1,t,t+interval '24 hours' from (select clock_timestamp()-interval '25 hours' t) launch",expired)
  for(const role of ['anon','authenticated']){
    await db.exec('SET ROLE '+role)
    await assert.rejects(q('select * from cashfree_launch_campaigns'),/permission denied/)
    await assert.rejects(q('select * from cashfree_launch_claims'),/permission denied/)
    await assert.rejects(quote(campaign,users[0].b,users[0].o),/permission denied/)
    await assert.rejects(reserve(campaign,users[0].b,users[0].o),/permission denied/)
    await db.exec('RESET ROLE')
  }
  await db.exec('SET ROLE service_role')
  const {b,o}=users[0]
  assert.equal((await quote(campaign,b,o)).state,'eligible')
  assert.equal(await count(),0)
  await assert.rejects(reserve(campaign,b,o),/Production checkout not independently authorized/)
  assert.equal(await count(),0)
  await db.exec('RESET ROLE; UPDATE cashfree_target SET production_checkout_authorized=true; SET ROLE service_role')
  assert.equal((await quote(hash('wrong'),b,o)).state,'unavailable')
  assert.equal((await quote(expired,b,o)).state,'expired')
  assert.equal((await reserve(expired,b,o)).state,'expired')
  assert.equal((await reserve(campaign,b,users[1].o)).state,'unavailable')
  assert.equal((await reserve(campaign,b,o,'2035-01-01')).state,'stale')
  const conflict=users[105]
  const ordinary=await normal(conflict.b,conflict.o,'monthly',9900)
  assert.equal(ordinary.state,'pending')
  assert.equal((await quote(campaign,conflict.b,conflict.o)).state,'conflict')
  assert.equal((await reserve(campaign,conflict.b,conflict.o)).state,'conflict')
  assert.equal(await count(),0)
  const annual=users[106]
  const yearly=await normal(annual.b,annual.o,'yearly',109900)
  assert.equal(yearly.state,'pending')
  console.log('PASS unseeded/rerunnable, service role grants, wrong/expired/unowned, no claim on quote or prior normal order, monthly/yearly ordinary amounts')
  const [a,c]=await Promise.all([reserve(campaign,b,o),reserve(campaign,duplicate,o)])
  assert.equal([a,c].filter(x=>x.state==='pending').length,1)
  assert.equal([a,c].filter(x=>x.state==='used').length,1)
  const first=[a,c].find(x=>x.state==='pending'),winner=a.state==='pending'?b:duplicate
  assert.equal(await count(),1)
  const retry=await reserve(campaign,winner,o)
  assert.equal(retry.fresh,false);assert.equal(retry.order_id,first.order_id);assert.equal(retry.amount_paise,100)
  assert.equal((await quote(campaign,winner,o)).state,'pending')
  await assert.rejects(q('update cashfree_launch_campaigns set code_hash=code_hash'),/Immutable/)
  await assert.rejects(q('delete from cashfree_launch_claims'),/permission denied/)
  for (let i=1;i<=101;i++){
    const u=users[i],r=await reserve(campaign,u.b,u.o)
    assert.equal(r.state,'pending'); assert.equal(r.amount_paise,100)
  }
  assert.equal(await count(),102)
  console.log('PASS overlapping same owner claim, same order resume, immutable claims, 102 distinct customers with no total cap')
  await assert.rejects(q("select record_cashfree_success($1,9900,'INR','wrong-amount',false)",first.order_id),/Payment mismatch/)
  await assert.rejects(q("select record_cashfree_success($1,100,'USD','wrong-currency',false)",first.order_id),/Payment mismatch/)
  const payment='synthetic-launch-success'
  const settled=(await one("select record_cashfree_success($1,100,'INR',$2,false) v",first.order_id,payment)).v
  assert.equal(settled.reconciliation_required,false)
  assert.ok(Date.parse(settled.paid_until)>Date.now()+29*86400000 && Date.parse(settled.paid_until)<Date.now()+31*86400000)
  assert.equal((await one("select record_cashfree_success($1,100,'INR',$2,false) v",first.order_id,payment)).v.already_processed,true)
  assert.equal((await quote(campaign,winner,o)).state,'used')
  assert.equal((await reserve(campaign,winner,o,settled.paid_until)).state,'used')
  const closed=users[103],closedOrder=await reserve(campaign,closed.b,closed.o)
  assert.equal((await one("select close_cashfree_order($1,'REJECTED') v",closedOrder.order_id)).v,true)
  assert.equal((await reserve(campaign,closed.b,closed.o)).state,'used')
  assert.equal((await quote(campaign,closed.b,closed.o)).state,'used')
  assert.equal(await count(),103)
  console.log('PASS exact ₹1 settlement, 30-day entitlement, replay idempotence, closed claim irreversible')
  console.log('ALL LAUNCH CAMPAIGN SQL FIXTURES PASSED (synthetic, in-memory)')
} finally { await db.close() }
