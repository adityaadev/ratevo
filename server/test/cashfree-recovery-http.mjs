import assert from 'node:assert/strict'
import { randomBytes, createHmac } from 'node:crypto'
import express from 'express'
import { createCashfreeRecoveryRouter, RECOVERY_BATCH_SIZE } from '../src/routes/cashfreeRecovery.js'

const secret=randomBytes(32).toString('base64url')
const env={NODE_ENV:'production',CASHFREE_ENV:'production',CASHFREE_RECOVERY_ENABLED:'true',
  CASHFREE_RECOVERY_HTTP_SECRET:secret,CRON_SECRET:'legacy-do-not-use'}
let calls=0, clock=1730000000000, running=null, release=null, fail=false, lost=false
const db=Symbol('mock-only')
const app=express()
app.use('/api/internal/cashfree',createCashfreeRecoveryRouter({env,now:()=>clock,db:()=>db,
  tick:async (target,batch)=>{
    calls++;assert.equal(target,db);assert.equal(batch,RECOVERY_BATCH_SIZE)
    if(running)await running
    if(fail)throw Error('private mock should never appear')
    return {claimed:1,applied:1,held:0,failed:lost?1:0,outcomes:{private:'do not expose'}}
  }}))
const srv=app.listen(0,'127.0.0.1');await new Promise(r=>srv.once('listening',r))
const url='http://127.0.0.1:'+srv.address().port+'/api/internal/cashfree/reconcile'
const realFetch=global.fetch;global.fetch=(target,opts)=>{assert.ok(String(target).startsWith(url));return realFetch(target,opts)}
const call=async({key=secret,method='POST',query='',body='{}',headers={},stamp=String(Math.floor(clock/1000))}={})=>{
 const signature=key==null?null:createHmac('sha256',key).update('ratevo-recovery-v1\nPOST\n/api/internal/cashfree/reconcile\n'+stamp).digest('hex')
 const r=await fetch(url+query,{method,headers:{'content-type':'application/json',...(signature==null?{}:{'x-ratevo-recovery-signature':signature,'x-ratevo-recovery-timestamp':stamp}),...headers},...(method==='GET'?{}:{body})})
 assert.equal(r.headers.get('cache-control'),'no-store')
 return {r,data:await r.json()}
}
try{
 assert.equal((await call()).r.status,404);env.CASHFREE_RECOVERY_HTTP_ENABLED='true'
 for(const key of [null,'bad', 'A'.repeat(secret.length),'legacy-do-not-use'])assert.equal((await call({key})).r.status,404)
 assert.equal((await call({key:null,headers:{'x-cron-secret':env.CRON_SECRET}})).r.status,404)
 assert.equal((await call({key:null,headers:{'x-ratevo-recovery-secret':secret}})).r.status,404)
 assert.equal((await call({stamp:String(Math.floor(clock/1000)-181)})).r.status,404)
 assert.equal((await call({stamp:String(Math.floor(clock/1000)+11)})).r.status,404)
 assert.equal((await call({key:null,query:'?secret='+secret})).r.status,404)
 for(const flag of ['CASHFREE_RECOVERY_HTTP_ENABLED','CASHFREE_RECOVERY_ENABLED','NODE_ENV','CASHFREE_ENV']){
  const old=env[flag];delete env[flag];assert.equal((await call()).r.status,404);env[flag]=old
 }
 const old=env.CASHFREE_RECOVERY_HTTP_SECRET;env.CASHFREE_RECOVERY_HTTP_SECRET='weak';assert.equal((await call({key:'weak'})).r.status,404);env.CASHFREE_RECOVERY_HTTP_SECRET=old
 assert.equal((await call({method:'GET'})).r.status,404);assert.equal((await call({query:'?limit=32'})).r.status,400);assert.equal((await call({body:'{"order_id":"do-not-load"}'})).r.status,400);assert.equal(calls,0)
 console.log('PASS recovery HTTP disabled by default, separate secret/header-only, invalid mode, no query/body control and no unauthenticated work')
 running=new Promise(r=>release=r);const first=call()
 while(calls===0)await new Promise(r=>setTimeout(r,5))
 const duplicate=await call();assert.equal(duplicate.r.status,429);assert.equal(duplicate.r.headers.get('retry-after'),'60');assert.equal(calls,1)
 clock+=120000;assert.equal((await call()).r.status,429);assert.equal(calls,1) // overlap beats cooldown
 release();const finished=await first;assert.equal(finished.r.status,200);assert.deepEqual(finished.data,{ok:true,claimed:1,applied:1,held:0,failed:0})
 running=null;clock+=60001;const reusedStamp=String(Math.floor(clock/1000));assert.equal((await call({stamp:reusedStamp})).r.status,200)
 assert.equal((await call()).r.status,429);assert.equal(calls,2)
 clock+=61000;assert.equal((await call({stamp:reusedStamp})).r.status,429);assert.equal(calls,2)
 console.log('PASS single in-flight run, process cooldown, fixed batch and coarse metrics only')
 clock+=60001;fail=true;const failure=await call();assert.equal(failure.r.status,503);assert.equal(failure.data.message,'Recovery temporarily unavailable');assert.equal((await call()).r.status,429)
 clock+=60001;fail=false;lost=true;const partial=await call();assert.equal(partial.r.status,503);assert.equal(partial.data.ok,false)
 clock+=60001;lost=false;assert.equal((await call()).r.status,200)
 console.log('PASS failed scope/worker and lost acknowledgement 503, no leaked detail, cooldown and later retry')
}finally{global.fetch=realFetch;await new Promise(r=>srv.close(r))}
