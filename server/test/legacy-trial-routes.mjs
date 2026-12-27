import assert from 'node:assert/strict'
import {mock} from 'node:test'
import express from 'express'
import {randomUUID} from 'node:crypto'

Object.assign(process.env,{NODE_ENV:'production',PAYMENTS_PROVIDER:'cashfree',CASHFREE_ENV:'production',CASHFREE_PRODUCTION_APP_ID:'synthetic',CASHFREE_PRODUCTION_SECRET_KEY:'synthetic-secret',CASHFREE_RECOVERY_ENABLED:'true',CLIENT_URL:'https://client.invalid',API_BASE_URL:'https://api.invalid',CASHFREE_PRODUCTION_CLIENT_ORIGIN:'https://client.invalid',CASHFREE_PRODUCTION_API_ORIGIN:'https://api.invalid',SUPABASE_URL:'https://db.invalid',CASHFREE_PRODUCTION_DB_ORIGIN:'https://db.invalid',CASHFREE_PRODUCTION_CHECKOUT_ENABLED:'true',BILLING_UI_ENABLED:'true',RATEVO_LEGACY_TRIAL_NOTICE_ENABLED:'false'})
const owner=randomUUID(),other=randomUUID(),legacy=randomUUID(),paid=randomUUID(),expired=randomUUID()
const DAY=86400000,start=new Date(Date.now()-3600000).toISOString(),end=new Date(Date.parse(start)+7*DAY).toISOString()
const link='https://search.google.com/local/writereview?placeid=SYNTHETIC'
const base={owner_id:owner,name:'Fixture Business',category:'Other',address:'Fixture',google_review_url:link,trial_used:true,paid_until:null,subscription_status:'trial',subscription_plan:null}
const rows=new Map([
 [legacy,{...base,id:legacy,slug:'legacy',created_at:new Date(Date.now()-30*DAY).toISOString(),trial_ends_at:end}],
 [paid,{...base,id:paid,slug:'paid',subscription_status:'active',subscription_plan:'monthly',paid_until:new Date(Date.now()+DAY).toISOString(),trial_ends_at:end}],
 [expired,{...base,id:expired,slug:'expired',trial_ends_at:new Date(Date.now()-1000).toISOString()}]
])
const notices=new Map([[legacy,{owner_id:owner,started_at:start,trial_ends_at:end,acknowledged:false}],[paid,{owner_id:owner,started_at:start,trial_ends_at:end,acknowledged:false}]])
const within=randomUUID(),outdated=randomUUID(),sessions=new Map([
 [within,{id:within,business_id:expired,created_at:new Date(Date.now()-15*60000).toISOString(),generation_count:0,generated_review:''}],
 [outdated,{id:outdated,business_id:expired,created_at:new Date(Date.now()-31*60000).toISOString(),generation_count:1,generated_review:'Existing saved draft'}]
])
let marker=true,noticeReads=0,ackWrites=0,businessWrites=0,reviewWrites=0
const db={auth:{getUser:async token=>({data:{user:[owner,other].includes(token)?{id:token,email:'fixture@example.invalid'}:null}})},rpc:async(name,params)=>{
 if(name==='cf_target_ok')return {data:true}
 if(name==='cf_production_checkout_ok')return {data:marker}
 if(name==='get_legacy_trial_notice'||name==='ack_legacy_trial_notice'){
  const b=rows.get(params.p_business_id),n=notices.get(params.p_business_id)
  if(name==='get_legacy_trial_notice')noticeReads++
  if(!b||!n||b.owner_id!==params.p_owner_id||n.owner_id!==params.p_owner_id||b.paid_until!==null||b.trial_ends_at!==n.trial_ends_at||Date.parse(n.trial_ends_at)<=Date.now())return {data:{state:'unavailable'}}
  if(name==='ack_legacy_trial_notice'&&!n.acknowledged){n.acknowledged=true;ackWrites++}
  return {data:{state:n.acknowledged?'acknowledged':'pending',started_at:n.started_at,trial_ends_at:n.trial_ends_at}}
 }
 throw Error('unexpected RPC '+name)
},from(table){
 const filters={},m=table==='businesses'?rows:table==='review_sessions'?sessions:null
 let action='read',input,columns='*'
 const match=x=>Object.entries(filters).every(([k,v])=>x[k]===v)
 const select=x=>columns==='*'?{...x}:Object.fromEntries(columns.split(',').map(k=>[k.trim(),x[k.trim()]]))
 async function run(){
  if(action==='insert'){
   if(table==='review_events'){reviewWrites++;return {data:[],error:null}}
   const row={...input,id:input.id??randomUUID()}
   if(table==='businesses'){businessWrites++;row.paid_until=null;row.subscription_plan=null}
   else reviewWrites++
   m.set(row.id,row);return {data:select(row),error:null}
  }
  if(action==='update'){
   const x=[...m.values()].find(match);if(!x)return {data:null,error:{code:'PGRST116'}}
   if(table==='businesses')businessWrites++;else reviewWrites++
   Object.assign(x,input);return {data:select(x),error:null}
  }
  if(table==='review_events')return {data:[],error:null}
  const x=[...m.values()].find(match);return x?{data:select(x),error:null}:{data:null,error:{code:'PGRST116'}}
 }
 return {select(c='*'){columns=c;return this},eq(k,v){filters[k]=v;return this},is(k,v){filters[k]=v;return this},order(){return this},insert(x){action='insert';input=x;return this},update(x){action='update';input=x;return this},single:run,then(resolve,reject){return run().then(resolve,reject)}}
}}
mock.module('../src/config/supabase.js',{namedExports:{supabase:()=>db,createAuthClient:()=>db}})
mock.module('../src/services/aiService.js',{namedExports:{generateReview:async()=> 'Synthetic draft only',MAX_GENERATIONS_PER_SESSION:5}})
const {authMiddleware}=await import('../src/middleware/auth.js')
const {default:billing}=await import('../src/routes/billing.js'),{default:business}=await import('../src/routes/business.js'),{default:review}=await import('../src/routes/review.js')
const app=express();app.use(express.json());app.use('/billing',billing);app.use('/business',authMiddleware,business);app.use('/review',review);app.use((e,req,res,next)=>res.status(500).json({message:e.message}))
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const host='http://127.0.0.1:'+server.address().port
const real=global.fetch;global.fetch=(url,opts)=>{assert.equal(new URL(url).origin,host);return real(url,opts)}
const call=async(path,body,token=owner)=>{const r=await fetch(host+path,{method:body?'POST':'GET',headers:{...(token?{authorization:'Bearer '+token}:{}),'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json().catch(()=>null)}}
const status=(id,token)=>call('/billing/status?business_id='+id,undefined,token)
const ack=(id,token)=>call('/billing/legacy-trial/acknowledge',{business_id:id},token)
try{
 const before={...rows.get(legacy)}
 assert.equal((await status(legacy)).data.legacy_trial_notice,null);assert.equal(noticeReads,0)
 assert.equal((await ack(legacy)).status,404)
 process.env.RATEVO_LEGACY_TRIAL_NOTICE_ENABLED='true'
 const r=await status(legacy);assert.equal(r.status,200);assert.equal(r.data.plan_kind,'trial');assert.equal(r.data.access_expires_at,end)
 assert.deepEqual(r.data.legacy_trial_notice,{business_id:legacy,owner_id:owner,start_at:start,expires_at:end,acknowledged:false})
 assert.equal((await status(legacy,other)).status,404)
 assert.equal((await ack(legacy,other)).status,404)
 assert.equal((await ack(legacy,null)).status,401)
 assert.equal((await ack(paid)).status,404)
 assert.equal((await status(paid)).data.legacy_trial_notice,null)
 assert.equal((await status(expired)).data.legacy_trial_notice,null)
 const first=await ack(legacy);assert.deepEqual(first.data,{business_id:legacy,acknowledged:true})
 assert.equal((await ack(legacy)).status,200);assert.equal(ackWrites,1)
 assert.equal((await status(legacy)).data.legacy_trial_notice.acknowledged,true)
 assert.deepEqual(rows.get(legacy),before);assert.equal(businessWrites,0)
 console.log('PASS scoped legacy notice, paid/new/expired/other owner excluded, ack once, no entitlement writes')
 const created=await call('/business',{name:'Synthetic New Business',category:'Other',address:'Fixture',google_review_url:link})
 assert.equal(created.status,201);assert.equal(Date.parse(created.data.trial_ends_at)-Date.parse(created.data.created_at),7*DAY)
 assert.ok(Date.parse(created.data.created_at)>Date.parse(start));assert.equal(created.data.trial_used,true);assert.equal((await status(created.data.id)).data.legacy_trial_notice,null)
 assert.equal(businessWrites,1)
 console.log('PASS actual create-business route begins exactly 168h trial on creation, no legacy notice')
 // Strict access remains explicitly opt-in. The public Google link stays visible;
 // an already-generated review and bounded existing session may still finish.
 assert.equal((await call('/business/'+expired+'/qr')).status,200)
 process.env.ENFORCE_TRIAL_LOCK='true';process.env.TRIAL_LOCK_ROLLOUT_APPROVED='true';process.env.ENFORCE_PAID_EXPIRY_STRICT='true'
 assert.equal((await call('/business/'+expired+'/qr')).status,402);assert.equal((await call('/business/'+legacy+'/qr')).status,200);assert.equal((await call('/business/'+paid+'/qr')).status,200)
 assert.equal((await status(expired)).status,200)
 const beforePublic=await call('/review/public/business/expired');assert.equal(beforePublic.data.review_available,true)
 process.env.ENFORCE_PUBLIC_REVIEW_TRIAL_LOCK='true'
 const pub=await call('/review/public/business/expired')
 assert.equal(pub.data.review_available,false);assert.equal(pub.data.google_review_url,link)
 for(const key of ['paid_until','trial_ends_at','trial_used','subscription_status','subscription_plan'])assert.ok(!(key in pub.data))
 assert.equal((await call('/review/start/expired',{rating:5})).status,402)
 assert.equal((await call('/review/generate/'+within,{rating:5})).status,200)
 assert.equal((await call('/review/generate/'+outdated,{rating:5})).status,402)
 assert.equal((await call('/review/session/'+outdated)).data.generated_review,'Existing saved draft')
 const activePub=await call('/review/public/business/paid');assert.equal(activePub.data.review_available,true)
 assert.equal((await call('/review/start/paid',{rating:5})).status,200)
 rows.get(paid).paid_until=new Date(Date.now()-1).toISOString()
 assert.equal((await call('/business/'+paid+'/qr')).status,402);assert.equal((await status(paid)).status,200)
 marker=false;assert.equal((await call('/business/'+paid+'/qr')).status,200)
 assert.equal(businessWrites,1)
 console.log('PASS strict trial/paid boundary, paid active QR/public unchanged, expiry only blocks assistance, Google direct and Billing remain, existing session drain and saved review')
}finally{global.fetch=real;await new Promise(r=>server.close(r))}
