import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
const {PGlite}=createRequire(resolve(process.argv[2], 'package.json'))('@electric-sql/pglite')
for(const includePhone of [false,true]) {
 const db=new PGlite(),owner=randomUUID(),other=randomUUID(),business=randomUUID(),foreign=randomUUID()
 const q=async(sql,args=[])=> (await db.query(sql,args)).rows
 try{
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
 CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${owner}'::uuid $$;
 GRANT USAGE ON SCHEMA auth TO authenticated;
 CREATE TABLE public.businesses(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_id uuid NOT NULL REFERENCES auth.users(id),name text NOT NULL,category text NOT NULL,address text NOT NULL,${includePhone?'phone text,':''}google_review_url text NOT NULL,slug text NOT NULL UNIQUE,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),trial_ends_at timestamptz,trial_used boolean DEFAULT false,subscription_status text DEFAULT 'trial',subscription_plan text,paid_until timestamptz);
 ALTER TABLE public.businesses ENABLE ROW LEVEL SECURITY;
 CREATE POLICY owner_select ON public.businesses FOR SELECT USING(auth.uid()=owner_id);
 CREATE POLICY owner_insert ON public.businesses FOR INSERT WITH CHECK(auth.uid()=owner_id);
 CREATE POLICY owner_update ON public.businesses FOR UPDATE USING(auth.uid()=owner_id);
 CREATE POLICY owner_delete ON public.businesses FOR DELETE USING(auth.uid()=owner_id);
 GRANT SELECT,INSERT,UPDATE,DELETE ON public.businesses TO authenticated;
 GRANT UPDATE(trial_ends_at,paid_until,subscription_status,subscription_plan,trial_used) ON public.businesses TO authenticated;
 GRANT ALL ON public.businesses TO service_role;
 INSERT INTO auth.users VALUES ('${owner}'),('${other}');
 INSERT INTO public.businesses(id,owner_id,name,category,address,google_review_url,slug) VALUES ('${business}','${owner}','QA','Test','Addr','https://x.invalid','qa'),('${foreign}','${other}','Other','Test','Addr','https://x.invalid','other');`)
 await db.exec('SET ROLE authenticated')
 assert.equal((await q('update businesses set paid_until=now() where id=$1 returning id',[business])).length,1)
 await db.exec('RESET ROLE');await q('update businesses set paid_until=null where id=$1',[business])
 const before=await q('select * from businesses order by id')
 const sql=readFileSync('database/migrations/003a_business_billing_privilege_hotfix.sql','utf8');
 await db.exec(sql);await db.exec(sql)
 assert.deepEqual(await q('select * from businesses order by id'),before)
 await db.exec('SET ROLE authenticated')
 for(const [col,val] of [['paid_until','now()'],['trial_ends_at','now()'],['subscription_status',"'active'"],['subscription_plan',"'yearly'"],['trial_used','true'],['owner_id',"'"+other+"'"]]) {
   await assert.rejects(q('update businesses set '+col+'='+val+' where id=$1',[business]),/permission denied/)
 }
 for(const [col,val] of [['paid_until','now()'],['trial_ends_at','now()'],['subscription_status',"'active'"],['subscription_plan',"'yearly'"],['trial_used','true']]){
   await assert.rejects(q("insert into businesses(owner_id,name,category,address,google_review_url,slug,"+col+") values ($1,'malicious','x','x','https://x.invalid','malicious',"+val+")",[owner]),/permission denied/)
 }
 assert.equal((await q("update businesses set name='Updated',category='Restaurant',address='New',google_review_url='https://x.invalid',slug='updated' where id=$1 returning name",[business]))[0].name,'Updated')
 if(includePhone) assert.equal((await q("update businesses set phone='9999999999' where id=$1 returning phone",[business]))[0].phone,'9999999999')
 assert.equal((await q("update businesses set name='Bad' where id=$1 returning id",[foreign])).length,0)
 const added=(await q("insert into businesses(owner_id,name,category,address,google_review_url,slug) values($1,'New','Test','Address','https://x.invalid','new') returning subscription_status,paid_until",[owner]))[0]
 assert.equal(added.subscription_status,'trial');assert.equal(added.paid_until,null)
 await db.exec('RESET ROLE; SET ROLE service_role')
 await q("update businesses set trial_used=true,paid_until=now()+interval '30 days',subscription_status='active',subscription_plan='monthly' where id=$1",[business])
 assert.equal((await q('select subscription_status from businesses where id=$1',[business]))[0].subscription_status,'active')
 console.log('PASS '+(includePhone?'with phone':'pre-004 without phone')+': exploit reproduced; post-hotfix billing/owner writes denied, legitimate owner settings/insert/RLS and backend entitlement update preserved; no row changes on migration rerun')
 }finally{await db.close()}
}
