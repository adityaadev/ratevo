import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
const {PGlite}=createRequire(resolve(process.argv[2],'package.json'))('@electric-sql/pglite')
const db=new PGlite(),q=async(sql)=>(await db.query(sql)).rows
try{
 await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;")
 for(const t of ['review_sessions','review_events']){
   await db.exec("CREATE TABLE "+t+" (id int primary key,owner_id text, payload text); ALTER TABLE "+t+" ENABLE ROW LEVEL SECURITY; CREATE POLICY owner_select_"+t+" ON "+t+" FOR SELECT TO authenticated USING(owner_id='qa-owner'); CREATE POLICY broad_insert_"+t+" ON "+t+" FOR INSERT WITH CHECK(true); GRANT SELECT,INSERT,UPDATE,DELETE ON "+t+" TO authenticated,anon,service_role; GRANT UPDATE(payload),INSERT(payload) ON "+t+" TO authenticated,anon; INSERT INTO "+t+" VALUES(1,'qa-owner','synthetic'),(2,'qa-other','synthetic');")
 }
 const sql=readFileSync('database/migrations/003b_review_table_grants.sql','utf8');await db.exec(sql);await db.exec(sql)
 for(const t of ['review_sessions','review_events']){
   await db.exec('SET ROLE anon');await assert.rejects(q('select * from '+t),/permission denied/);await db.exec('RESET ROLE')
   await db.exec('SET ROLE authenticated');assert.equal((await q('select id from '+t)).length,1);await assert.rejects(q("insert into "+t+" values(3,'qa-owner','x')"),/permission denied/);await assert.rejects(q("update "+t+" set payload='x'"),/permission denied/);await assert.rejects(q("delete from "+t),/permission denied/);await db.exec('RESET ROLE')
   await db.exec('SET ROLE service_role');assert.equal((await q('select * from '+t)).length,2);await q("insert into "+t+" values(3,'qa-owner','x')");await q("update "+t+" set payload='y' where id=3");await q("delete from "+t+" where id=3");await db.exec('RESET ROLE')
 }
 console.log('PASS 003b idempotent RLS-preserving review session/event grants, anon denied, auth owner read only, service role writes')
}finally{await db.close()}