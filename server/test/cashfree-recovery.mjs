// Called from cashfree-checkout.mjs with its in-memory PGlite and synthetic modules.
// These are interleavings on one connection, not independent PostgreSQL transactions.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export async function testAutonomous({ db, one, query, client, load, scope, call }) {
  const { reconcileTick, outsideHistory } = await load('services/cashfreeReconciliation.js')
  const { checkoutEnabled, gatewayScope } = await load('config/cashfree.js')
  const env = globalThis.billingFixture.env
  const original = global.fetch
  const gateway = new Map()
  const reads = []
  const sandbox = { p_scope: scope, p_origin: 'https://db.invalid' }
  const admin = async (sql,...values) => {
    await db.exec('RESET ROLE')
    try { return await query(sql,...values) }
    finally { await db.exec('SET ROLE service_role') }
  }
  const later = async () => admin("update cashfree_recovery set due_at=now()+interval '3 days'")
  const due = async (o,age=5) => admin("update cashfree_recovery set due_at=now()-make_interval(secs=>$2) where order_id=$1",o.id,age)
  const info = o => one('select * from cashfree_recovery where order_id=$1',o.id)
  const payment = o => one('select * from payments where cashfree_order_id=$1',o.id)
  const biz = o => one('select * from businesses where id=$1',o.business)
  const ledger = o => query('select * from cashfree_settlements where order_id=$1 order by payment_id',o.id)
  const purchase = async (o, plan='monthly') => (await one(
    "select reserve_cashfree_order(id,owner_id,$2,$3,'INR',paid_until) as r from businesses where id=$1",
    o.business,plan,plan==='monthly'?9900:109900)).r
  async function fixture() {
    const business = randomUUID(), owner = randomUUID()
    await admin('insert into auth.users(id) values($1)',owner)
    await query("insert into businesses(id,owner_id,name,phone) values($1,$2,'QA','9999999999')",business,owner)
    const {order_id:id}=await purchase({business})
    assert.ok(id)
    const o={id,business,owner,state:'ACTIVE',ids:[]}
    gateway.set(id,o)
    return o
  }
  const tick = async (o) => {
    await later()
    await due(o)
    return reconcileTick(client,1)
  }
  const claim = async () => (await client.rpc('claim_cashfree_probe',sandbox)).data
  const complete = (job,ids) => client.rpc('finish_cashfree_probe',{
    ...sandbox,p_order:job.order_id,p_generation:job.generation,p_outcome:'success',p_ids:ids,
  })
  const forbidDelete = async o => {
    await assert.rejects(admin('delete from businesses where id=$1',o.business),e=>['23001','23503'].includes(e.code) && /foreign key/.test(e.message))
    await assert.rejects(admin('delete from auth.users where id=$1',o.owner),e=>['23001','23503'].includes(e.code) && /foreign key/.test(e.message))
    assert.equal((await payment(o)).owner_id,o.owner)
    assert.equal((await biz(o)).id,o.business)
  }
  const beforeGate=env.API_BASE_URL
  const allowed = []
  global.fetch=async(url,opts)=>{
    const parsed=new URL(url)
    const match=parsed.pathname.match(/^\/pg\/orders\/([a-zA-Z0-9_-]+)(\/payments)?$/)
    if (!match || opts.method!=='GET' || parsed.origin!=='https://sandbox.cashfree.com' || !gateway.has(match[1])) {
      allowed.push(false)
      throw Error('Unexpected gateway operation')
    }
    const o=gateway.get(match[1])
    reads.push(o.id)
    if (o.networkError) throw Error('synthetic timeout')
    if (o.missing) return Response.json({}, {status:404})
    if (!match[2]) return Response.json({order_id:o.id,order_amount:o.wrong?1:99,order_currency:'INR',order_status:o.state})
    return Response.json([{order_id:o.id,payment_status:'FAILED'},...o.ids.map(id=>({
      order_id:o.id,cf_payment_id:id,payment_status:'SUCCESS',payment_amount:99,payment_currency:'INR'
    }))])
  }
  try {
    await assert.rejects(reconcileTick(client,33),/batch size/)
    // Exercise both serial outcomes. The real two-session lock race is a separate gate.
    for(const parent of ['businesses','auth.users']) {
      const owner=randomUUID(), business=randomUUID()
      await admin('insert into auth.users(id) values($1)',owner)
      await query("insert into businesses(id,owner_id,name) values($1,$2,'discardable')",business,owner)
      await admin('delete from '+parent+' where id=$1',parent==='businesses'?business:owner)
      await assert.rejects(query("select reserve_cashfree_order($1,$2,'monthly',9900,'INR',null)",business,owner),
        e=>e.code==='P0002')
      assert.deepEqual(await query("select id from payments where owner_id=$1",owner),[])
    }
    const a=await fixture()
    await forbidDelete(a)
    await assert.rejects(query("update payments set cashfree_order_id='changed' where business_id=$1",a.business),/Immutable/)
    await assert.rejects(admin("delete from payments where business_id=$1",a.business),e=>['23001','23503'].includes(e.code) && /foreign key/.test(e.message))
    const abandoned=await fixture()
    await assert.rejects(admin('update businesses set owner_id=$1 where id=$2',abandoned.owner,a.business),
      e=>['23001','23503'].includes(e.code))
    await assert.rejects(query("delete from payments where business_id=$1",a.business),e=>e.code==='42501')
    await admin("insert into webhook_events(event_type,cashfree_order_id,cashfree_payment_id,idempotency_key,payload_jsonb) values('PAYMENT_SUCCESS_WEBHOOK',$1,'stored','t34','{}')",abandoned.id)

    // Deliberately disable new checkout. The worker still uses the same read-only identity.
    const checkoutPolicy=await load('config/features.js')
    const saved=env.CASHFREE_ENV
    env.CASHFREE_ENV='production'
    const live=await import(new URL('../src/config/cashfree.js?hold',import.meta.url))
    assert.equal(live.checkoutEnabled(),false)
    env.CASHFREE_ENV=saved
    assert.equal(checkoutPolicy.PAYMENTS_PROVIDER,'cashfree')
    delete env.API_BASE_URL
    assert.equal(checkoutEnabled(),false)
    a.state='EXPIRED'
    await tick(a)
    assert.equal((await payment(a)).status,'failed')
    await forbidDelete(a)
    a.ids=['late-autonomous']
    abandoned.state='PAID'
    abandoned.ids=['stored']
    await later()
    await due(a);await due(abandoned)
    const recovered=await reconcileTick(client,2)
    assert.equal(recovered.applied,2)
    assert.equal((await one("select processed from webhook_events where idempotency_key='t34'")).processed,true)
    const paid=await biz(a)
    assert.equal(paid.subscription_plan,'monthly')
    assert.equal((await ledger(a))[0].disposition,'applied')
    assert.equal((await tick(a)).applied,0)
    assert.deepEqual(await biz(a),paid)
    await forbidDelete(a)
    assert.equal((await purchase(a,'yearly')).state,'active_plan')
    assert.equal((await purchase(a)).fresh,true)
    a.ids.push('additional-autonomous')
    await tick(a)
    await tick(a)
    assert.deepEqual((await ledger(a)).map(r=>r.disposition),['review','applied'])
    assert.deepEqual(await biz(a),paid)
    const extra=await fixture()
    extra.ids=['multiple1','multiple2'];extra.state='PAID'
    assert.equal((await tick(extra)).held,2)
    assert.equal((await ledger(extra)).length,2)
    assert.equal((await biz(extra)).paid_until,null)
    const expired=await fixture()
    await query("select close_cashfree_order($1,'EXPIRED')",expired.id)
    await query("update businesses set subscription_status='active',subscription_plan='monthly',paid_until=now()-interval '1 minute' where id=$1",expired.business)
    assert.equal((await purchase(expired,'yearly')).fresh,true)
    console.log('PASS T34 synthetic worker tick, late, additional and duplicate attempts, deletion restriction, plan gates')

    const job=await fixture()
    await later(); await due(job)
    const first=await claim()
    assert.equal(first.order_id,job.id)
    assert.equal(await claim(),null)
    await admin("update cashfree_recovery set due_at=now()-interval '1 second',lease_until=now()-interval '1 second' where order_id=$1",job.id)
    await assert.rejects(complete(first,['expired-lease']),/Stale probe/)
    const second=await claim()
    assert.notEqual(first.generation,second.generation)
    assert.equal(Number((await info(job)).reclaims),1)
    await assert.rejects(complete(first,['obsolete']),/Stale probe/)
    assert.deepEqual(await ledger(job),[])
    assert.equal((await payment(job)).status,'pending')
    // Mid-batch identity collision must roll back both the first insert and inbox processing.
    await assert.rejects(complete(second,['aaa-partial','stored']),/duplicate/)
    assert.deepEqual(await ledger(job),[])
    assert.equal((await biz(job)).paid_until,null)
    await complete(second,['reclaimed'])
    await assert.rejects(complete(second,['reclaimed']),/Stale probe/)
    assert.equal((await ledger(job)).length,1)
    await forbidDelete(job)
    console.log('PASS expired and reclaimed lease fences, crash recovery, batch rollback, replay')

    const bad=await fixture(), good=await fixture(), wrong=await fixture()
    bad.missing=true;wrong.wrong=true;good.state='PAID';good.ids=['fair']
    await later(); await due(bad,30); await due(wrong,20); await due(good,10)
    const attempts=reads.length
    assert.equal((await reconcileTick(client,1)).claimed,1)
    const initial=await info(bad)
    assert.equal(initial.outcome,'missing')
    assert.equal((await payment(bad)).status,'pending')
    await reconcileTick(client,1)
    assert.equal((await info(wrong)).escalation,'mismatch')
    assert.equal((await reconcileTick(client,1)).applied,1)
    assert.deepEqual([...new Set(reads.slice(attempts))],[bad.id,wrong.id,good.id])
    await due(bad)
    await reconcileTick(client,1)
    assert.ok((await info(bad)).due_at>initial.due_at)
    bad.missing=false;bad.networkError=true
    await tick(bad)
    assert.equal((await info(bad)).outcome,'error')
    bad.networkError=false;bad.state='UNKNOWN'
    await tick(bad)
    assert.equal((await info(bad)).outcome,'ambiguous')
    assert.equal((await payment(bad)).status,'pending')
    assert.deepEqual(await ledger(bad),[])
    const boundary=Date.parse('2026-03-31T18:30:00Z')
    assert.equal(outsideHistory('2025-03-31T18:29:59Z',boundary),true)
    assert.equal(outsideHistory('2025-03-31T18:30:00Z',boundary),false)
    assert.equal(outsideHistory('2025-03-31T18:29:59Z',boundary-1),false)
    const old=await fixture()
    await query("select close_cashfree_order($1,'EXPIRED')",old.id)
    const ancient={...old,id:'ancient'}
    await query("insert into payments(business_id,owner_id,cashfree_order_id,plan_id,amount_paise,status,created_at) values ($1,$2,'ancient','monthly',9900,'pending',now()-interval '5 years')",old.business,old.owner)
    const readCount=reads.length
    await tick(ancient)
    assert.equal((await info(ancient)).escalation,'history')
    assert.equal((await payment(ancient)).status,'pending')
    assert.equal(reads.length,readCount)
    await assert.rejects(client.rpc('claim_cashfree_probe',{...sandbox,p_scope:scope.replace('sandbox','production')}),/scope mismatch/)
    await assert.rejects(client.rpc('claim_cashfree_probe',{...sandbox,p_scope:'sandbox:'+'a'.repeat(64)}),/scope mismatch/)
    env.SUPABASE_URL=env.CASHFREE_SANDBOX_DB_ORIGIN='https://wrong.invalid'
    await assert.rejects(reconcileTick(client),/Unverified/)
    env.SUPABASE_URL=env.CASHFREE_SANDBOX_DB_ORIGIN=sandbox.p_origin
    assert.equal(gatewayScope().p_scope,scope)
    assert.equal(reads.length,readCount)
    await db.exec("RESET ROLE; SET ROLE authenticated")
    await assert.rejects(claim(),e=>e.code==='42501')
    await assert.rejects(query("select * from cashfree_recovery"),e=>e.code==='42501')
    await db.exec("RESET ROLE; SET ROLE service_role")
    assert.deepEqual(allowed,[])
    console.log('PASS bounded fairness, retry backoff, ambiguity, history cutoff, merchant and environment isolation')
  } finally {
    env.API_BASE_URL=beforeGate
    global.fetch=original
  }
}
