import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
const {PGlite}=createRequire(resolve(process.argv[2], 'package.json'))('@electric-sql/pglite')
const db=new PGlite()
const q=async(sql,args=[]) => (await db.query(sql,args)).rows
const OWNER='11111111-1111-4111-8111-111111111111', OTHER='22222222-2222-4222-8222-222222222222'
const B='33333333-3333-4333-8333-333333333333', FOREIGN='44444444-4444-4444-8444-444444444444'
const migration=readFileSync(new URL('../../database/migrations/010_security_hardening.sql',import.meta.url),'utf8')
try {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${OWNER}'::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE public.businesses (
      id uuid PRIMARY KEY, owner_id uuid NOT NULL, name text NOT NULL,
      google_review_url text NOT NULL, slug text NOT NULL, trial_ends_at timestamptz, paid_until timestamptz
    );
    CREATE TABLE public.payments (id integer PRIMARY KEY, business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE);
    CREATE TABLE public.review_sessions (id integer PRIMARY KEY, business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE);
    ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "Owners can view own businesses" ON businesses FOR SELECT USING(auth.uid()=owner_id);
    CREATE POLICY "Owners can insert own businesses" ON businesses FOR INSERT WITH CHECK(auth.uid()=owner_id);
    CREATE POLICY "Owners can update own businesses" ON businesses FOR UPDATE USING(auth.uid()=owner_id);
    CREATE POLICY "Owners can delete own businesses" ON businesses FOR DELETE USING(auth.uid()=owner_id);
    GRANT SELECT,DELETE ON businesses TO authenticated;
    GRANT INSERT(id,owner_id,name,google_review_url,slug), UPDATE(name,google_review_url,slug) ON businesses TO authenticated;
    GRANT UPDATE(slug) ON businesses TO PUBLIC;
    GRANT ALL ON businesses TO service_role;
    INSERT INTO businesses VALUES ('${B}','${OWNER}','Synthetic','https://g.page/synthetic/review','synthetic',NULL,now()+interval '30 days');
    INSERT INTO businesses VALUES ('${FOREIGN}','${OTHER}','Other','https://g.page/other/review','other',NULL,NULL);
    INSERT INTO payments VALUES (1,'${B}');
    INSERT INTO review_sessions VALUES (1,'${B}');
  `)
  // Reproduce direct bypass only in this disposable database and roll it back.
  await db.exec('BEGIN; SET ROLE authenticated')
  assert.equal((await q("UPDATE businesses SET google_review_url='https://example.invalid' WHERE id=$1 RETURNING google_review_url",[B]))[0].google_review_url,'https://example.invalid')
  await q("DELETE FROM businesses WHERE id=$1",[B])
  await db.exec('RESET ROLE')
  assert.equal((await q('SELECT count(*)::int AS n FROM payments'))[0].n,0)
  assert.equal((await q('SELECT count(*)::int AS n FROM review_sessions'))[0].n,0)
  await db.exec('ROLLBACK')
  // Migration is idempotent and preserves existing customer records.
  await db.exec(migration); await db.exec(migration)
  await db.exec('SET ROLE authenticated')
  assert.equal((await q('SELECT id FROM businesses')).length,1)
  assert.equal((await q('SELECT id FROM businesses'))[0].id,B)
  for (const stmt of [
    "UPDATE businesses SET google_review_url='https://example.invalid' WHERE id=$1",
    "UPDATE businesses SET slug='bad' WHERE id=$1",
    "UPDATE businesses SET paid_until=now() WHERE id=$1",
    "DELETE FROM businesses WHERE id=$1",
  ]) await assert.rejects(q(stmt,[B]),/permission denied/)
  await assert.rejects(q("INSERT INTO businesses(id,owner_id,name,google_review_url,slug) VALUES($1,$2,'New','https://example.invalid','new')",[FOREIGN,OWNER]),/permission denied/)
  await db.exec('RESET ROLE; SET ROLE anon')
  await assert.rejects(q("UPDATE businesses SET slug='bad' WHERE id=$1",[B]),/permission denied/)
  await db.exec('RESET ROLE; SET ROLE service_role')
  assert.equal((await q("UPDATE businesses SET name='Edited via API' WHERE id=$1 RETURNING name",[B]))[0].name,'Edited via API')
  await q("INSERT INTO businesses(id,owner_id,name,google_review_url,slug,trial_ends_at) VALUES('55555555-5555-4555-8555-555555555555',$1,'New API business','https://g.page/new/review','new',now()+interval '7 days')",[OWNER])
  await db.exec('RESET ROLE')
  assert.equal((await q('SELECT count(*)::int AS n FROM payments'))[0].n,1)
  assert.equal((await q('SELECT count(*)::int AS n FROM review_sessions'))[0].n,1)
  assert.equal((await q('SELECT count(*)::int AS n FROM businesses'))[0].n,3)
  console.log('PASS actual PostgreSQL engine: pre-migration bypass reproduced/rolled back; post-migration browser writes denied, RLS owner read and service-role create/edit preserved, payment/review history retained; rerun idempotent')
} finally { await db.close() }
