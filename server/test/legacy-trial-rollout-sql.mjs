import assert from 'node:assert/strict'
import { randomUUID,createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const { PGlite }=createRequire(resolve(process.argv[2]||import.meta.dirname,'package.json'))('@electric-sql/pglite')
process.chdir(fileURLToPath(new URL('../../',import.meta.url)))
const db=new PGlite()
const q=async(sql,...args)=>(await db.query(sql,args)).rows,one=async(...args)=>(await q(...args))[0]
const owner=randomUUID(),other=randomUUID()
const ids=Object.fromEntries(['oldNull','oldUsed','oldExpired','oldGrace','paidGrace','oldPending','oldFailed','activePaid','historicalPaid','historicSub','historicRefund','paidMarker','newAfter','activeUnknown','lateUnpaid'].map(k=>[k,randomUUID()]))
const start=new Date(Date.now()-3600000), cutoff=start, end=new Date(start.getTime()+168*3600000)
const old=new Date(start.getTime()-86400000)
const notice=async(id,who=owner)=>(await one('select get_legacy_trial_notice($1,$2) value',id,who)).value
const ack=async(id,who=owner)=>(await one('select ack_legacy_trial_notice($1,$2) value',id,who)).value
const preview=async()=>(await one('select preview_legacy_trial_rollout($1,$2) value',cutoff,start)).value
const apply=async()=>(await one('select apply_legacy_trial_rollout($1,$2) value',cutoff,start)).value
const reserve=async id=>(await one("select reserve_cashfree_order($1,$2,'monthly',9900,'INR',null) value",id,owner)).value
const inspect=id=>one('select * from businesses where id=$1',id)
try {
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${owner}'::uuid $$;
  GRANT USAGE ON SCHEMA auth TO authenticated;
  CREATE TABLE businesses(id uuid PRIMARY KEY,owner_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,name text,category text,address text,phone text,google_review_url text,slug text,trial_ends_at timestamptz,trial_used boolean,subscription_status text,subscription_plan text,paid_until timestamptz,updated_at timestamptz,created_at timestamptz NOT NULL DEFAULT now());
  GRANT ALL ON businesses TO service_role,authenticated;`)
 for(const who of [owner,other])await q('insert into auth.users values($1)',who)
 for(const [key,id] of Object.entries(ids))await q("insert into businesses(id,owner_id,name,phone,subscription_status,trial_used,created_at) values($1,$2,$3,'9999999999','trial',false,$4)",id,key==='oldUsed'?other:owner,key,key==='newAfter'?new Date(start.getTime()+5000):old)
 await q("update businesses set trial_ends_at=$2,trial_used=true where id=$1",ids.oldUsed,new Date(start.getTime()+30000))
 await q("update businesses set trial_ends_at=$2,trial_used=true,subscription_status='expired' where id=$1",ids.oldExpired,old)
 await q("update businesses set trial_ends_at=$2,trial_used=true,subscription_status='grace' where id=$1",ids.oldGrace,old)
 await q("update businesses set paid_until=$2,subscription_status='grace',subscription_plan='monthly' where id=$1",ids.paidGrace,old)
 await q("update businesses set trial_ends_at=$2,trial_used=true where id=$1",ids.newAfter,new Date(start.getTime()+5000+168*3600000))
 await q("update businesses set paid_until=$2,subscription_status='active',subscription_plan='monthly' where id=$1",ids.activePaid,end)
 await q("update businesses set subscription_plan='monthly',subscription_status='expired' where id=$1",ids.paidMarker)
 await q("update businesses set subscription_status='active' where id=$1",ids.activeUnknown)
 await q("update businesses set subscription_status='active' where id=$1",ids.lateUnpaid)
 for(const file of ['005_cashfree_safe_fulfillment.sql','006_cashfree_recovery.sql','007_cashfree_production_gate.sql','008_cashfree_pilot_coupon.sql'])await db.exec(readFileSync('database/migrations/'+file,'utf8'))
 await q("insert into cashfree_target(scope,origin,production_checkout_authorized) values($1,'https://db.invalid',true)",'production:'+createHash('sha256').update('trial-fixture').digest('hex'))
 const pending=await reserve(ids.oldPending);assert.equal(pending.state,'pending')
 const failed=await reserve(ids.oldFailed);assert.equal(failed.state,'pending')
 await q("select close_cashfree_order($1,'REJECTED')",failed.order_id)
 const historic=await reserve(ids.historicalPaid);assert.equal(historic.state,'pending')
 await q("select record_cashfree_success($1,9900,'INR',$2,false)",historic.order_id,randomUUID())
 // Model historic paid record with no current deadline/plan, e.g. legacy import.
 await q("update businesses set paid_until=null,subscription_plan=null,subscription_status='expired' where id=$1",ids.historicalPaid)
 const refunded=await reserve(ids.historicRefund);assert.equal(refunded.state,'pending')
 await q("update payments set status='refunded' where cashfree_order_id=$1",refunded.order_id)
 await q("insert into billing_subscriptions(business_id,plan_id,status,amount_paise,currency,paid_until) values($1,'monthly','expired',9900,'INR',$2)",ids.historicSub,old)
 const before=await q('select * from businesses order by id')
 const paymentRows=await q('select * from payments order by id')
 const migration=readFileSync('database/migrations/009_legacy_trial_rollout.sql','utf8')
 await db.exec(migration);await db.exec(migration)
 assert.deepEqual(await q('select * from businesses order by id'),before)
 assert.deepEqual(await q('select * from payments order by id'),paymentRows)
 console.log('PASS additive migration idempotent, no business/payment changes')
 const expected=[ids.oldNull,ids.oldUsed,ids.oldExpired,ids.oldGrace,ids.oldPending,ids.oldFailed].sort()
 const dry=await preview()
 assert.equal(dry.count,expected.length)
 assert.deepEqual(dry.targets.map(t=>t.business_id).sort(),expected)
 assert.deepEqual(await q('select * from businesses order by id'),before)
 await db.exec('BEGIN')
 const rehearsal=await apply();assert.deepEqual(rehearsal.targets.sort(),expected)
 await db.exec('ROLLBACK')
 assert.deepEqual(await q('select * from businesses order by id'),before)
 assert.equal((await one('select count(*)::int n from legacy_trial_rollout')).n,0)
 console.log('PASS preview and rolled-back rehearsal, exact exclusions incl paid/refund/settlement/subscription/plan marker/new')
 const operator=readFileSync('database/checks/legacy_trial_rollout_operator.sql','utf8')
 const fill=(ids)=>operator.replace('cutoff_at timestamptz := NULL;', "cutoff_at timestamptz := '"+cutoff.toISOString()+"';")
   .replace('started_at timestamptz := NULL;', "started_at timestamptz := '"+start.toISOString()+"';")
   .replace('reviewed_ids uuid[] := NULL;', "reviewed_ids uuid[] := ARRAY["+ids.map(id=>"'"+id+"'").join(',')+"]::uuid[];")
 await assert.rejects(db.exec(fill([ids.oldNull])),/preview differs/)
 await db.exec('ROLLBACK')
 await db.exec(fill(expected))
 assert.equal((await one('select count(*)::int n from legacy_trial_rollout')).n,0)
 assert.deepEqual(await q('select * from businesses order by id'),before)
 console.log('PASS manual rollback template rejects drift and leaves all rows unchanged')

 const rollout=await apply();assert.deepEqual(rollout.targets.sort(),expected)
 for(const id of expected){
  const b=await inspect(id);assert.equal(new Date(b.trial_ends_at).getTime(),end.getTime());assert.equal(b.trial_used,true);assert.equal(b.subscription_status,'trial')
 }
 for(const prior of before.filter(b=>!expected.includes(b.id)))assert.deepEqual(await inspect(prior.id),prior)
 assert.deepEqual(await q('select * from payments order by id'),paymentRows)
 assert.equal((await preview()).state,'already_applied')
 assert.equal((await apply()).count,0)
 await q("update businesses set subscription_status='trial' where id=$1",ids.lateUnpaid)
 assert.equal((await apply()).count,0);assert.equal((await inspect(ids.lateUnpaid)).trial_ends_at,null)
 await assert.rejects(q('select apply_legacy_trial_rollout($1,$2)',cutoff,new Date(start.getTime()+1000)),/already fixed/)
 console.log('PASS fixed exact 168h dates, single execution, paid/new rows unchanged')
 for(const role of ['anon','authenticated']){
  await db.exec('SET ROLE '+role);await assert.rejects(notice(ids.oldNull),/permission denied/);await assert.rejects(ack(ids.oldNull),/permission denied/);await assert.rejects(apply(),/permission denied/);await assert.rejects(q('select * from legacy_trial_notices'),/permission denied/);await db.exec('RESET ROLE')
 }
 await db.exec('SET ROLE service_role')
 await assert.rejects(apply(),/permission denied/)
 await assert.rejects(q('select * from legacy_trial_notices'),/permission denied/)
 await assert.rejects(q('update legacy_trial_notices set trial_ends_at=now()'),/permission denied/)
 assert.equal((await notice(ids.oldNull,other)).state,'unavailable')
 assert.equal((await ack(ids.oldNull,other)).state,'unavailable')
 assert.equal((await notice(ids.oldUsed,other)).state,'pending')
 assert.equal((await notice(ids.newAfter)).state,'unavailable')
 assert.equal((await notice(ids.activePaid)).state,'unavailable')
 const p=await notice(ids.oldNull);assert.equal(p.state,'pending');assert.equal(Date.parse(p.trial_ends_at),end.getTime())
 const bBefore=await inspect(ids.oldNull),a=await ack(ids.oldNull)
 assert.equal(a.state,'acknowledged')
 assert.deepEqual(await ack(ids.oldNull),a);assert.deepEqual(await notice(ids.oldNull),a)
 assert.deepEqual(await inspect(ids.oldNull),bBefore)
 // Settlement after rollout wins; acknowledgement cannot override paid access.
 const paid=await reserve(ids.oldNull)
 assert.equal((await one("select record_cashfree_success($1,9900,'INR',$2,false) value",paid.order_id,randomUUID())).value.reconciliation_required,false)
 const paidRow=await inspect(ids.oldNull)
 assert.equal((await notice(ids.oldNull)).state,'unavailable')
 assert.equal((await ack(ids.oldNull)).state,'unavailable')
 assert.deepEqual(await inspect(ids.oldNull),paidRow)
 await db.exec('RESET ROLE')
 await q("update businesses set trial_ends_at=$2 where id=$1",ids.oldExpired,old)
 await q("update businesses set trial_ends_at=$2,trial_used=true,subscription_status='grace' where id=$1",ids.oldGrace,old)
 await q("update businesses set paid_until=$2,subscription_status='grace',subscription_plan='monthly' where id=$1",ids.paidGrace,old)
 assert.equal((await notice(ids.oldExpired)).state,'unavailable')
 console.log('PASS restricted ledger/RPC, ownership, refresh/dismissal stable, settlement supersedes legacy notice')
}finally{await db.close()}
