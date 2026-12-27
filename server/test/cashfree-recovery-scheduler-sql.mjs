import assert from 'node:assert/strict'
import { randomBytes, createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const req=createRequire(resolve(process.argv[2],'package.json'))
const {PGlite}=req('@electric-sql/pglite')
const {pgcrypto}=await import(pathToFileURL(req.resolve('@electric-sql/pglite/contrib/pgcrypto')))
const db=new PGlite({extensions:{pgcrypto}})
const secret=randomBytes(32).toString('base64url')
try{
 await db.exec(`CREATE SCHEMA extensions;CREATE EXTENSION pgcrypto SCHEMA extensions;
 CREATE SCHEMA vault;CREATE SCHEMA cron;CREATE SCHEMA net;
 CREATE TABLE vault.decrypted_secrets(name text,decrypted_secret text);
 CREATE TABLE cron.job(name text,schedule text,command text);
 CREATE TABLE net.http_request_queue(url text,body jsonb,headers jsonb,timeout_milliseconds int);
 CREATE FUNCTION cron.schedule(name text,schedule text,command text) RETURNS bigint LANGUAGE SQL AS
 $$ INSERT INTO cron.job VALUES(name,schedule,command) RETURNING 1::bigint $$;
 CREATE FUNCTION net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int) RETURNS bigint LANGUAGE SQL AS
 $$ INSERT INTO net.http_request_queue VALUES(url,body,headers,timeout_milliseconds) RETURNING 1::bigint $$;
 CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;`)
 await db.query('INSERT INTO vault.decrypted_secrets VALUES($1,$2)',['ratevo_cashfree_recovery_scheduler',secret])
 const docs=readFileSync('database/checks/cashfree_recovery_scheduler.md','utf8').replace(/\r\n/g,'\n')
 const sql=docs.match(/\`\`\`sql\n([\s\S]+?)\n\`\`\`/)[1]
 await db.exec(sql)
 const job=(await db.query('SELECT command,schedule FROM cron.job')).rows[0]
 assert.equal(job.schedule,'*/5 * * * *');assert.ok(!job.command.includes(secret))
 await db.exec(job.command)
 const item=(await db.query('SELECT * FROM net.http_request_queue')).rows[0]
 const stamp=item.headers['x-ratevo-recovery-timestamp']
 const expected=createHmac('sha256',secret).update('ratevo-recovery-v1\nPOST\n/api/internal/cashfree/reconcile\n'+stamp).digest('hex')
 assert.equal(item.headers['x-ratevo-recovery-signature'],expected)
 assert.ok(!JSON.stringify(item).includes(secret));assert.equal(item.url,'https://approved-render-service.invalid/api/internal/cashfree/reconcile')
 assert.equal(item.timeout_milliseconds,150000);assert.deepEqual(item.body,{})
 await db.query('INSERT INTO vault.decrypted_secrets VALUES($1,$2)',['ratevo_cashfree_recovery_scheduler',secret])
 await db.exec(job.command);assert.equal((await db.query('SELECT count(*)::int AS n FROM net.http_request_queue')).rows[0].n,1)
 await db.exec(readFileSync('database/checks/cashfree_recovery_scheduler_preflight.sql','utf8'))
 console.log('PASS exact documented SQL compiles with synthetic cron/net/Vault stubs, pgcrypto HMAC parity, no reusable secret in queued request, duplicate Vault names deny, metadata preflight parses')
}finally{await db.close()}
