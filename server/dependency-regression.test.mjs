
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createBusinessSchema,updateBusinessSchema,startReviewSchema,generateReviewSchema,trackEventSchema,signupSchema,loginSchema,createOrderSchema} from './src/utils/validation.js';
import {errorHandler} from './src/middleware/errorHandler.js';
const BID='a0000000-0000-4000-8000-000000000001', UID='b0000000-0000-4000-8000-000000000002';
const input={name:'Synthetic Business',category:'Testing',address:'Synthetic Address',phone:'',google_review_url:'https://search.google.com/local/writereview?placeid=SYNTHETIC'};
let inserted;
mock.module('./src/config/supabase.js',{namedExports:{createAuthClient:()=>({auth:{}}),supabase:()=>({auth:{getUser:async()=>({data:{user:{id:UID}},error:null})},from(table){assert.equal(table,'businesses');return{insert(v){inserted=v;return {select(){return {single:async()=>({data:{id:BID,...inserted},error:null})}}}}}}})}});
mock.module('./src/utils/slug.js',{namedExports:{generateUniqueSlug:async()=> 'synthetic-business'}});
const {default:business}=await import('./src/routes/business.js');
process.env.PAYMENTS_PROVIDER='cashfree';
const {default:auth}=await import('./src/routes/auth.js');
const {default:review}=await import('./src/routes/review.js');
const {default:billing}=await import('./src/routes/billing.js');
const app=express();app.use(express.json());app.use((req,res,next)=>{req.user={id:UID};next()});app.use('/business',business);app.use('/auth',auth);app.use('/review',review);app.use('/billing',billing);app.use(errorHandler);
const s=app.listen(0,'127.0.0.1');await new Promise(r=>s.once('listening',r));const host='http://127.0.0.1:'+s.address().port;
async function post(body){return fetch(host+'/business',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})}
test('Zod4 compatible business valid payload, real router 201 and exact seven-day trial',async()=>{const r=await post(input);assert.equal(r.status,201);const actual=await r.json();assert.equal(actual.owner_id,UID);assert.equal(actual.subscription_status,'trial');assert.equal(actual.trial_used,true);assert(Math.abs(Date.parse(actual.trial_ends_at)-Date.now()-604800000)<5000)});
test('Zod4 invalid body returns expected HTTP400 errors array, not an exception',async()=>{let r=await post({...input,name:''});assert.equal(r.status,400);let data=await r.json();assert.equal(data.message,'Validation error');assert(data.errors.some(x=>x.field==='name'&&typeof x.message==='string'));r=await post({...input,google_review_url:'invalid'});assert.equal(r.status,400);data=await r.json();assert(data.errors.some(x=>x.field==='google_review_url'));});
test('all public validation schemas maintain valid and invalid contract',()=>{assert(updateBusinessSchema.safeParse({name:'new name'}).success);assert(signupSchema.safeParse({email:'qa@example.invalid',password:'longpass123'}).success);assert(!signupSchema.safeParse({email:'bad',password:'x'}).success);assert(loginSchema.safeParse({email:'qa@example.invalid',password:'x'}).success);assert(startReviewSchema.safeParse({rating:5,selected_feedback:['helpful_staff'],customer_text:'Test'}).success);assert(!generateReviewSchema.safeParse({rating:999}).success);assert(trackEventSchema.safeParse({business_id:BID,session_id:UID,event_type:'feedback_submitted',metadata:{nested:{x:1},flag:true}}).success);assert(createOrderSchema.safeParse({business_id:BID,plan_id:'monthly'}).success);assert(!createOrderSchema.safeParse({business_id:BID,plan_id:'unknown'}).success)});
test('actual Resend SDK v6 request shape and success/rejection handling, all fetch mocked',async()=>{
 process.env.RESEND_API_KEY='re_synthetic_only';const real=global.fetch;let fail=false,calls=[];
 try{global.fetch=async (url,opts={})=>{assert.equal(new URL(url).hostname,'api.resend.com');const payload=JSON.parse(opts.body);calls.push(payload);assert.equal(opts.method,'POST');assert(payload.to.includes('qa@example.invalid'));return fail?new Response(JSON.stringify({name:'validation_error',message:'Synthetic rejection for qa@example.invalid'}),{status:400,headers:{'content-type':'application/json'}}):new Response(JSON.stringify({id:'synthetic-id'}),{status:200,headers:{'content-type':'application/json'}})};
 const {sendTrialReminderEmail,sendPaymentReceiptEmail}=await import('./src/services/email.js');
 const trial=await sendTrialReminderEmail({to:'qa@example.invalid',businessName:'Synthetic <Test>',trialEndsAt:new Date().toISOString(),daysLeft:2,type:'two_days'});assert.equal(trial.success,true);assert(calls[0].html.includes('&lt;Test&gt;'));
 const receipt=await sendPaymentReceiptEmail({to:'qa@example.invalid',businessName:'Synthetic Test',planId:'monthly',amountPaise:9900,orderId:'synthetic-order',paidAt:new Date().toISOString()});assert.equal(receipt.success,true);assert.equal(calls.length,2);
 fail=true;const rejected=await sendTrialReminderEmail({to:'qa@example.invalid',businessName:'Synthetic',trialEndsAt:new Date().toISOString(),daysLeft:2,type:'two_days'});assert.equal(rejected.success,false);assert(!rejected.error.includes('qa@example.invalid'));
 }finally{global.fetch=real;delete process.env.RESEND_API_KEY}
});
test('actual invalid signup/login/review/billing routes return expected HTTP400 before any downstream call', async()=>{
 const cases=[['/auth/signup',{email:'bad',password:'x'}],['/auth/login',{email:'bad',password:''}],['/review/start/synthetic',{rating:6}],['/review/generate/'+BID,{rating:0}],['/review/events',{session_id:'bad',business_id:BID,event_type:'bad'}]];
 for(const [path,body] of cases){const r=await fetch(host+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer synthetic-token'},body:JSON.stringify(body)});assert.equal(r.status,400,path);const data=await r.json();assert(data.message&&data.errors,path);}
});
test('disabled billing returns 404 before downstream calls',async()=>{const r=await fetch(host+'/billing/orders',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer synthetic-token'},body:JSON.stringify({business_id:BID,plan_id:'unknown',checkout_version:3})});assert.equal(r.status,404);assert.equal((await r.json()).message,'Payments not enabled')});
test.after(()=>new Promise(resolve=>s.close(resolve)));
