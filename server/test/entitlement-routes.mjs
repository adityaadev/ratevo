import assert from 'node:assert/strict'
import {mock} from 'node:test'
import express from 'express'
const owner='a0000000-0000-4000-8000-000000000001',id='b0000000-0000-4000-8000-000000000002',other='c0000000-0000-4000-8000-000000000003'
Object.assign(process.env,{NODE_ENV:'production',PAYMENTS_PROVIDER:'cashfree',CASHFREE_ENV:'production',CASHFREE_PRODUCTION_APP_ID:'synthetic',CASHFREE_PRODUCTION_SECRET_KEY:'synthetic-secret',CASHFREE_RECOVERY_ENABLED:'true',CLIENT_URL:'https://client.invalid',API_BASE_URL:'https://api.invalid',CASHFREE_PRODUCTION_CLIENT_ORIGIN:'https://client.invalid',CASHFREE_PRODUCTION_API_ORIGIN:'https://api.invalid',SUPABASE_URL:'https://db.invalid',CASHFREE_PRODUCTION_DB_ORIGIN:'https://db.invalid',CASHFREE_PRODUCTION_CHECKOUT_ENABLED:'true',BILLING_UI_ENABLED:'true'})
let marker=true, row={id,owner_id:owner,slug:'qa',name:'Synthetic',category:'Test',address:'QA',google_review_url:'https://search.google.com/local/writereview?placeid=QA',trial_ends_at:null,paid_until:null,subscription_status:'trial',subscription_plan:null,trial_used:true},writes=0
const db={auth:{getUser:async()=>({data:{user:{id:owner}},error:null})},rpc:async(name)=>({data:name==='cf_target_ok'||name==='cf_production_checkout_ok'&&marker,error:null}),from(table){
 const filters={},chain={select(){return this},eq(k,v){filters[k]=v;return this},order(){return this},insert(){writes++;return this},update(){writes++;return this},single:async()=>{if(table==='businesses'){const found=Object.entries(filters).every(([k,v])=>row[k]===v);return found?{data:{...row},error:null}:{data:null,error:{code:'PGRST116'}}}throw Error('unexpected single '+table)},then(resolve){assert.equal(table,'review_events');resolve({data:[],error:null})}};return chain
}}
mock.module('../src/config/supabase.js',{namedExports:{supabase:()=>db,createAuthClient:()=>db}})
mock.module('../src/services/aiService.js',{namedExports:{generateReview:()=>{throw Error('unexpected AI')},MAX_GENERATIONS_PER_SESSION:5}})
const {default:business}=await import('../src/routes/business.js'),{default:analytics}=await import('../src/routes/analytics.js'),{default:review}=await import('../src/routes/review.js'),{default:billing}=await import('../src/routes/billing.js')
const app=express();app.use(express.json());app.use((req,res,next)=>{req.user={id:owner};next()});app.use('/business',business);app.use('/analytics',analytics);app.use('/review',review);app.use('/billing',billing);app.use((e,req,res,next)=>res.status(500).json({message:e.message}))
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const host='http://127.0.0.1:'+server.address().port
const real=global.fetch;global.fetch=(url,opts)=>{assert.equal(new URL(url).origin,host);return real(url,opts)}
const get=path=>fetch(host+path,{headers:{authorization:'Bearer synthetic'}})
const start=()=>fetch(host+'/review/start/qa',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({rating:5})})
try{
 assert.equal((await get('/business/'+id+'/qr')).status,200);assert.equal((await get('/analytics/'+id)).status,200)
 const current=await (await get('/billing/status?business_id='+id)).json();assert.equal(current.plan_kind,'unknown');assert.equal(current.access_expires_at,null);assert.equal(current.trial_lock_enforced,false);assert.equal(writes,0)
 process.env.ENFORCE_TRIAL_LOCK='true';process.env.TRIAL_LOCK_ROLLOUT_APPROVED='true'
 assert.equal((await get('/business/'+id+'/qr')).status,402);assert.equal((await get('/analytics/'+id)).status,402);assert.equal((await get('/business/'+other+'/qr')).status,404);assert.equal((await get('/analytics/'+other)).status,404)
 const status=await (await get('/billing/status?business_id='+id)).json();assert.equal(status.trial_lock_enforced,true);assert.equal(status.access_eligible,false);assert.equal(writes,0)
 assert.equal((await get('/business/'+id)).status,200)
 let pub=await(await get('/review/public/business/qa')).json();assert.equal(pub.review_available,true);assert.ok(!('paid_until' in pub));assert.ok(!('trial_ends_at' in pub))
 process.env.ENFORCE_PUBLIC_REVIEW_TRIAL_LOCK='true';pub=await(await get('/review/public/business/qa')).json();assert.equal(pub.review_available,false);assert.equal((await start()).status,402);assert.equal(writes,0)
 row.trial_ends_at=new Date(Date.now()+3600000).toISOString();assert.equal((await get('/analytics/'+id)).status,200);assert.equal((await get('/business/'+id+'/qr')).status,200)
 row.trial_ends_at=new Date(Date.now()-3600000).toISOString();row.paid_until=new Date(Date.now()-1000).toISOString();row.subscription_status='active';row.subscription_plan='monthly'
 assert.equal((await get('/analytics/'+id)).status,200);process.env.ENFORCE_PAID_EXPIRY_STRICT='true';assert.equal((await get('/analytics/'+id)).status,402)
 row.paid_until=new Date(Date.now()+3600000).toISOString();assert.equal((await get('/analytics/'+id)).status,200)
 row.paid_until=new Date(Date.now()-1000).toISOString();marker=false;assert.equal((await get('/business/'+id+'/qr')).status,200);assert.equal(writes,0)
 console.log('PASS actual Express owner scope, status read-only missing legacy, armed expired analytics/QR 402, recovery routes accessible, separate public gate and stripped metadata, strict paid cutoff and valid paid access; marker revocation safely restores prior access')
}finally{global.fetch=real;await new Promise(r=>server.close(r))}