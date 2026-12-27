import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Test-only in-memory PostgreSQL. Optional argument points at a directory with
// installed @electric-sql/pglite. No production connection or external calls.
const { PGlite } = createRequire(resolve(process.argv[2] || import.meta.dirname, 'package.json'))('@electric-sql/pglite')
process.chdir(fileURLToPath(new URL('../../', import.meta.url)))
const db = new PGlite()
const query = async (sql,...args) => (await db.query(sql,args)).rows
const one = async (...args) => (await query(...args))[0]
const owner = randomUUID(), other = randomUUID()
const [a,b,c,d,e,f,g,h] = Array.from({length:8}, randomUUID)
const hash = s => createHash('sha256').update(s).digest('hex')
const coupon = hash('synthetic-coupon'), expired = hash('synthetic-expired')
const ordinaryConflict = hash('synthetic-ordinary'), oddConflict = hash('synthetic-odd')
const closed = hash('synthetic-closed'), short = hash('synthetic-short'), blocked = hash('synthetic-blocked')
const quote = async (key,business,who) => (await one('select quote_cashfree_coupon($1,$2,$3) value',key,business,who)).value
const reserve = async (key,business,who,expected=null) =>
  (await one('select reserve_cashfree_coupon_order($1,$2,$3,$4) value',key,business,who,expected)).value
const normal = async (business,who,plan,amount,expected=null) =>
  (await one("select reserve_cashfree_order($1,$2,$3,$4,'INR',$5) value",business,who,plan,amount,expected)).value
const seed = async (key,window) =>
  query("insert into cashfree_pilot_coupons(code_hash,created_at,expires_at) values($1,clock_timestamp()-interval '1 day',clock_timestamp()+$2::interval)",key,window)
const inspectCoupon = key => one('select * from cashfree_pilot_coupons where code_hash=$1',key)
try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${owner}'::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE businesses(id uuid PRIMARY KEY,owner_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,name text,category text,address text,phone text,google_review_url text,slug text,trial_ends_at timestamptz,trial_used boolean,subscription_status text,subscription_plan text,paid_until timestamptz,updated_at timestamptz);
    GRANT ALL ON businesses TO service_role, authenticated;
    GRANT UPDATE(paid_until,subscription_status,subscription_plan,trial_used,trial_ends_at) ON businesses TO authenticated;`)
  for (const who of [owner,other]) await query('insert into auth.users values($1)',who)
  for (const [business,who] of [[a,owner],[b,other],[c,owner],[d,owner],[e,owner],[f,owner],[g,owner],[h,owner]]) {
    await query("insert into businesses(id,owner_id,name,phone,subscription_status,trial_used,trial_ends_at) values($1,$2,'Synthetic QA','9999999999','trial',false,null)",business,who)
  }
  for (const name of ['005_cashfree_safe_fulfillment.sql','006_cashfree_recovery.sql','007_cashfree_production_gate.sql','008_cashfree_pilot_coupon.sql','008_cashfree_pilot_coupon.sql'])
    await db.exec(readFileSync('database/migrations/'+name,'utf8'))
  const scope='production:'+hash('fixture-app-id')
  await query("insert into cashfree_target(scope,origin) values($1,'https://db.invalid')",scope)
  for (const key of [coupon,ordinaryConflict,oddConflict,closed,blocked]) await seed(key,'1 day')
  await seed(expired,'-1 second')

  for(const role of ['anon','authenticated']) {
    await db.exec('SET ROLE '+role)
    await assert.rejects(query('select * from cashfree_pilot_coupons'),/permission denied/)
    await assert.rejects(quote(coupon,a,owner),/permission denied/)
    await assert.rejects(reserve(coupon,a,owner),/permission denied/)
    await db.exec('RESET ROLE')
  }
  await db.exec('SET ROLE service_role')
  await assert.rejects(query('delete from cashfree_pilot_coupons'),/permission denied/)
  await assert.rejects(query("update cashfree_pilot_coupons set amount_paise=9900"),/permission denied/)
  await assert.rejects(seed(hash('unexpected'),'1 day'),/permission denied/)
  assert.equal((await quote(blocked,a,owner)).state,'eligible') // UI separately gates quote on backend availability
  await assert.rejects(reserve(blocked,a,owner),/Production checkout not independently authorized/)
  assert.equal((await inspectCoupon(blocked)).claimed_order_id,null)
  assert.equal((await one('select count(*)::int n from payments')).n,0)
  await db.exec('RESET ROLE; UPDATE cashfree_target SET production_checkout_authorized=true; SET ROLE service_role')
  console.log('PASS migration rerun, private RLS grants, no direct coupon seeding, disabled production rolls back reservation')

  assert.equal((await quote(hash('wrong'),a,owner)).state,'unavailable')
  assert.equal((await quote(coupon,a,other)).state,'unavailable')
  assert.equal((await reserve(coupon,a,other)).state,'unavailable')
  assert.equal((await quote(expired,a,owner)).state,'unavailable')
  assert.equal((await reserve(expired,a,owner)).state,'unavailable')
  assert.equal((await reserve(coupon,a,owner,'2035-01-01T00:00:00Z')).state,'stale')
  assert.equal((await inspectCoupon(coupon)).claimed_order_id,null)
  const q = await quote(coupon,a,owner)
  assert.deepEqual([q.state,q.amount_paise,q.plan_id,q.currency],['eligible',100,'monthly','INR'])
  console.log('PASS wrong/expired/unowned coupon, stale entitlement no mutation')

  // PGlite serializes one embedded connection; these overlapping calls also
  // verify competing-owner invariants. Independent backend sessions are a
  // separate deployment rehearsal requirement.
  const requests = await Promise.all([reserve(coupon,a,owner),reserve(coupon,b,other)])
  assert.equal(requests.filter(r=>r.state==='pending').length,1)
  assert.equal(requests.filter(r=>r.state==='unavailable').length,1)
  const first = requests.find(r=>r.state==='pending')
  const claimed = await inspectCoupon(coupon)
  assert.equal(first.amount_paise,100)
  assert.equal(claimed.claimed_order_id,first.order_id)
  assert.equal((await one("select count(*)::int n from payments where amount_paise=100")).n,1)
  const winner = claimed.claimed_business_id, winnerOwner = claimed.claimed_owner_id
  const loser=winner===a?b:a, loserOwner=winner===a?other:owner
  assert.equal((await quote(coupon,loser,loserOwner)).state,'unavailable')
  assert.equal((await reserve(coupon,loser,loserOwner)).state,'unavailable')
  assert.equal((await quote(coupon,winner,winnerOwner)).state,'pending')
  const retry=await reserve(coupon,winner,winnerOwner)
  assert.equal(retry.order_id,first.order_id); assert.equal(retry.fresh,false)
  assert.equal(retry.key,first.key); assert.equal(retry.amount_paise,100)
  await assert.rejects(query('update cashfree_pilot_coupons set claimed_at=clock_timestamp() where code_hash=$1',coupon),/Immutable Cashfree coupon identity/)
  console.log('PASS competing owner, one immutable order, original idempotent retry')

  const ordinary = await normal(c,owner,'monthly',9900)
  assert.equal(ordinary.state,'pending')
  assert.equal((await quote(ordinaryConflict,c,owner)).state,'conflict')
  assert.equal((await reserve(ordinaryConflict,c,owner)).state,'conflict')
  assert.equal((await inspectCoupon(ordinaryConflict)).claimed_order_id,null)
  const atypical = await normal(d,owner,'monthly',100)
  assert.equal(atypical.state,'pending')
  assert.equal((await reserve(oddConflict,d,owner)).state,'conflict')
  assert.equal((await inspectCoupon(oddConflict)).claimed_order_id,null)
  const annual = await normal(e,owner,'yearly',99000)
  assert.equal(annual.state,'pending')
  for (const [order,expected] of [[ordinary.order_id,9900],[annual.order_id,99000],[first.order_id,100]]) {
    const row=await one('select amount_paise,currency,plan_id from payments where cashfree_order_id=$1',order)
    assert.equal(row.amount_paise,expected);assert.equal(row.currency,'INR')
    assert.equal((await one('select amount_paise from billing_subscriptions where cashfree_order_id=$1',order)).amount_paise,expected)
  }
  console.log('PASS existing ordinary checkout (even INR 1) cannot be adopted; normal monthly/yearly unchanged')

  await assert.rejects(query("select record_cashfree_success($1,9900,'INR','wrong-amount',false)",first.order_id),/Payment mismatch/)
  await assert.rejects(query("select record_cashfree_success($1,100,'USD','wrong-currency',false)",first.order_id),/Payment mismatch/)
  await assert.rejects(query("select record_cashfree_success($1,100,'INR','discount-on-normal',false)",ordinary.order_id),/Payment mismatch/)
  const payment="synthetic-coupon-success"
  const settle=(await one("select record_cashfree_success($1,100,'INR',$2,false) value",first.order_id,payment)).value
  assert.equal(settle.reconciliation_required,false)
  const expiry=Date.parse(settle.paid_until)
  assert.ok(expiry > Date.now()+29*86400000 && expiry < Date.now()+31*86400000)
  const business=await one('select paid_until,subscription_status,subscription_plan from businesses where id=$1',winner)
  assert.equal(business.subscription_status,'active')
  assert.equal(business.subscription_plan,'monthly')
  assert.equal(+new Date(business.paid_until),expiry)
  const ledger=await one('select amount_paise,disposition,receipt_state,paid_until from cashfree_settlements where payment_id=$1',payment)
  assert.equal(ledger.amount_paise,100);assert.equal(ledger.disposition,'applied');assert.equal(ledger.receipt_state,'pending')
  assert.equal((await one("select record_cashfree_success($1,100,'INR',$2,false) value",first.order_id,payment)).value.already_processed,true)
  assert.equal((await quote(coupon,winner,winnerOwner)).state,'unavailable')
  assert.equal((await reserve(coupon,winner,winnerOwner,settle.paid_until)).state,'unavailable')
  assert.equal((await reserve(coupon,loser,loserOwner)).state,'unavailable')
  console.log('PASS amount/currency mismatches refused, synthetic INR 1 settlement extends exactly monthly, receipt pending, replay cannot redeem')

  const closedOrder=await reserve(closed,f,owner)
  assert.equal(closedOrder.state,'pending')
  assert.equal((await one("select close_cashfree_order($1,'REJECTED') value",closedOrder.order_id)).value,true)
  assert.equal((await reserve(closed,f,owner)).state,'unavailable')
  assert.equal((await reserve(closed,g,owner)).state,'unavailable')
  assert.equal((await inspectCoupon(closed)).claimed_order_id,closedOrder.order_id)

  await db.exec('RESET ROLE');await seed(short,'2 seconds');await db.exec('SET ROLE service_role')
  const shortOrder = await reserve(short,g,owner)
  assert.equal(shortOrder.state,'pending')
  await new Promise(resolve=>setTimeout(resolve,2100))
  assert.equal((await quote(short,g,owner)).state,'pending')
  assert.equal((await reserve(short,g,owner)).order_id,shortOrder.order_id)
  await db.exec('RESET ROLE')
  await query("update payments set gateway_expires_at=clock_timestamp()-interval '1 second' where cashfree_order_id=$1",shortOrder.order_id)
  await db.exec('SET ROLE service_role')
  assert.equal((await quote(short,g,owner)).state,'unavailable')
  assert.equal((await reserve(short,g,owner)).state,'unavailable')
  assert.equal((await reserve(short,h,owner)).state,'unavailable')
  console.log('PASS rejected order permanently claimed; coupon-expired original gateway order can resume, expired gateway order cannot')
  console.log('ALL PILOT COUPON SQL FIXTURES PASSED (in-memory synthetic only)')
} finally { await db.close() }
