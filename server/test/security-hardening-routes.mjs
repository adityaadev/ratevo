import test,{mock} from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import {canonicalGoogleReviewLink,buildReviewLink} from '../src/utils/googleReviewLink.js'
import {safeLogPath} from '../src/middleware/safeLogPath.js'
const B='33333333-3333-4333-8333-333333333333', S='44444444-4444-4444-8444-444444444444', OWNER='55555555-5555-4555-8555-555555555555'
let currentLink='https://search.google.com/local/writereview?placeid=abc', selected, writes=[]
const fullSession={business_id:B,rating:4,feedback_data:['good'],customer_text:'synthetic feedback',generated_review:'synthetic draft',generation_count:1,created_at:'synthetic'}
mock.module('../src/config/supabase.js',{namedExports:{supabase:()=>({from(table){
  let filters={},columns,write,op
  const q={select(v='*'){columns=v;return q},eq(k,v){filters[k]=v;return q},insert(v){op='insert';write=v;return q},update(v){op='update';write=v;return q},async single(){
    if(table==='review_sessions'){
      selected=columns
      if(filters.id!==S)return {data:null,error:{code:'PGRST116'}}
      return {data:Object.fromEntries(columns.split(',').map(c=>[c,fullSession[c]])),error:null}
    }
    assert.equal(table,'businesses')
    if(op){
      if(op==='update'&&(filters.owner_id!==OWNER||filters.id!==B))return {data:null,error:{code:'PGRST116'}}
      writes.push({op,write,filters});return {data:{id:B,...write},error:null}
    }
    return {data:{id:B,slug:'synthetic',name:'Synthetic',google_review_url:currentLink},error:null}
  }}
  return q
}})}})
mock.module('../src/utils/slug.js',{namedExports:{generateUniqueSlug:async()=> 'synthetic'}})
mock.module('../src/services/aiService.js',{namedExports:{MAX_GENERATIONS_PER_SESSION:5,generateReview:async()=>{throw Error('Unexpected provider call')}}})
mock.module('../src/services/entitlements.js',{namedExports:{ENTITLEMENT_COLUMNS:'trial_ends_at,paid_until,subscription_status,subscription_plan,trial_used',accessDecision:async()=>({allowed:true}),enforcementActive:async()=>false,publicAccessDenied:res=>res.status(402).end(),trialDeadline:created=>new Date(created.getTime()+604800000).toISOString(),ownerAccessDenied:res=>res.status(402).end()}})
const {default:review}=await import('../src/routes/review.js')
const {default:business}=await import('../src/routes/business.js')
const {errorHandler}=await import('../src/middleware/errorHandler.js')
const app=express();app.use(express.json());app.use('/api/review',review);app.use('/api/business',(req,res,next)=>{req.user={id:OWNER};next()},business);app.use(errorHandler)
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r))
const host='http://127.0.0.1:'+server.address().port
const send=(method,path,body)=>fetch(host+path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)})
test('canonical Google-only read and write links; reject unsafe legacy destinations',async()=>{
  for(const invalid of ['javascript:alert(1)','https://example.invalid','http://g.page/review','https://g.page.example.invalid/a/review','https://user@g.page/a/review','https://search.google.com/redirect?url=https://example.invalid','https://search.google.com/local/writereview?placeid=%3Cscript%3E'])assert.equal(canonicalGoogleReviewLink(invalid),null)
  assert.equal(await buildReviewLink('https://g.page/r/abc/review?source=qr#extra'),'https://g.page/r/abc/review')
  assert.equal(canonicalGoogleReviewLink('https://search.google.com/local/writereview?placeid=abc&source=qr#extra'),'https://search.google.com/local/writereview?placeid=abc')
  currentLink='https://example.invalid';let r=await fetch(host+'/api/review/public/business/synthetic');assert.equal(r.status,200);assert.equal((await r.json()).google_review_url,null)
  currentLink='https://g.page/r/abc/review';r=await fetch(host+'/api/review/public/business/synthetic');assert.equal((await r.json()).google_review_url,currentLink)
})
test('public session resume keeps only UI contract with no-store and validation',async()=>{
  const r=await fetch(host+'/api/review/session/'+S.toUpperCase());assert.equal(r.status,200);assert.match(r.headers.get('cache-control'),/no-store/)
  assert.equal(selected,'business_id,rating,feedback_data,customer_text,generated_review')
  assert.deepEqual(Object.keys(await r.json()).sort(),['business_id','customer_text','feedback_data','generated_review','rating'])
  const invalid=await fetch(host+'/api/review/session/not-a-uuid');assert.equal(invalid.status,400);assert.match(invalid.headers.get('cache-control'),/no-store/)
})
test('existing business API creates and edits with canonical URL, validates and checks owner',async()=>{
  const input={name:'Synthetic',category:'Other',address:'Synthetic',google_review_url:'https://g.page/r/abc/review',phone:''}
  assert.equal((await send('POST','/api/business',input)).status,201)
  assert.equal(writes[0].write.owner_id,OWNER);assert.equal(writes[0].write.trial_used,true)
  assert.equal((await send('PUT','/api/business/'+B,{name:'Edited',google_review_url:input.google_review_url})).status,200)
  assert.equal(writes[1].filters.owner_id,OWNER)
  assert.equal((await send('PUT','/api/business/'+S,{name:'Other business'})).status,404)
  assert.equal((await send('PUT','/api/business/'+B,{google_review_url:'https://example.invalid'})).status,400)
  assert.equal(writes.length,2)
})
test('no secret query or session capability in request logs',()=>{
  assert.equal(safeLogPath('/api/cron/trial-reminders?secret=synthetic-key'),'/api/cron/trial-reminders')
  assert.equal(safeLogPath('/api/review/session/'+S+'?token=secret'),'/api/review/session/[REDACTED]')
  assert.equal(safeLogPath('/api/review/generate/'+S),'/api/review/generate/[REDACTED]')
  assert.equal(safeLogPath('/api/business/'+B),'/api/business/'+B)
})
test('anonymous session read limit is active without affecting other routes',async()=>{
  let final
  for(let i=0;i<120;i++){final=await fetch(host+'/api/review/session/'+S);await final.text()}
  assert.equal(final.status,429);assert.match(final.headers.get('cache-control'),/no-store/)
  assert.equal((await fetch(host+'/api/review/public/business/synthetic')).status,200)
})
test.after(()=>new Promise(r=>server.close(r)))
