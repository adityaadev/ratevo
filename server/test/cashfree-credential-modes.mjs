import assert from 'node:assert/strict'
import {createHash,createHmac} from 'node:crypto'
const original=global.fetch
let calls=[]
global.fetch=async(url,options)=>{calls.push({url,options});return Response.json({order_id:'qa-order',order_status:'ACTIVE'})}
const clean=()=>{for(const key of Object.keys(process.env))if(key.startsWith('CASHFREE_'))delete process.env[key]}
const load=()=>import('../src/config/cashfree.js?test='+Math.random())
const scope=(id,env)=>env+':'+createHash('sha256').update(id).digest('hex')
const raw=Buffer.from('{"synthetic":true}'),timestamp='123',sign=key=>createHmac('sha256',key).update(timestamp).update(raw).digest('base64')
try{
 clean();Object.assign(process.env,{NODE_ENV:'production',CASHFREE_ENV:'production',CASHFREE_RECOVERY_ENABLED:'true',SUPABASE_URL:'https://db.invalid',CASHFREE_PRODUCTION_DB_ORIGIN:'https://db.invalid',CASHFREE_APP_ID:'sandbox-fixture',CASHFREE_SECRET_KEY:'sandbox-secret-fixture',CASHFREE_WEBHOOK_SECRET:'sandbox-hook'})
 let m=await load();assert.equal(m.gatewayScope(),null);assert.equal(m.checkoutEnabled(),false);await assert.rejects(m.getCashfreeOrder('qa-order',()=>true));assert.equal(calls.length,0)
 process.env.CASHFREE_PRODUCTION_APP_ID='production-fixture';m=await load();assert.equal(m.gatewayScope(),null)
 process.env.CASHFREE_PRODUCTION_SECRET_KEY='production-secret-fixture';m=await load();assert.deepEqual(m.gatewayScope(),{p_origin:'https://db.invalid',p_scope:scope('production-fixture','production')});assert.equal(m.checkoutEnabled(),false)
 assert.equal(m.verifyCashfreeWebhookSignature(raw,sign('production-secret-fixture'),timestamp),true);assert.equal(m.verifyCashfreeWebhookSignature(raw,sign('sandbox-hook'),timestamp),false)
 await assert.rejects(m.getCashfreeOrder('qa-order'),/not independently authorized/);await assert.rejects(m.getCashfreePayments('qa-order',()=>false),/not independently authorized/);assert.equal(calls.length,0)
 await m.getCashfreeOrder('qa-order',async()=>true);assert.equal(calls[0].url,'https://api.cashfree.com/pg/orders/qa-order');assert.equal(calls[0].options.headers['x-client-id'],'production-fixture');assert.equal(calls[0].options.headers['x-client-secret'],'production-secret-fixture')
 process.env.CASHFREE_PRODUCTION_WEBHOOK_SECRET='';m=await load();assert.equal(m.verifyCashfreeWebhookSignature(raw,sign('production-secret-fixture'),timestamp),false)
 process.env.CASHFREE_PRODUCTION_WEBHOOK_SECRET='production-hook';m=await load();assert.equal(m.verifyCashfreeWebhookSignature(raw,sign('production-hook'),timestamp),true)
 delete process.env.CASHFREE_RECOVERY_ENABLED;assert.equal(m.gatewayScope(),null);await assert.rejects(m.getCashfreeOrder('qa-order',()=>true));assert.equal(calls.length,1)
 console.log('PASS production never falls back to sandbox credentials, explicit recovery and scope, independent reads, production-only signature')
 Object.assign(process.env,{NODE_ENV:'test',CASHFREE_ENV:'sandbox',CASHFREE_SANDBOX_DB_ORIGIN:'https://db.invalid'})
 m=await load();assert.equal(m.gatewayScope().p_scope,scope('sandbox-fixture','sandbox'));await m.getCashfreeOrder('qa-order');assert.equal(calls[1].url,'https://sandbox.cashfree.com/pg/orders/qa-order');assert.equal(calls[1].options.headers['x-client-id'],'sandbox-fixture');assert.equal(calls[1].options.headers['x-client-secret'],'sandbox-secret-fixture');assert.equal(m.verifyCashfreeWebhookSignature(raw,sign('sandbox-hook'),timestamp),true)
 process.env.NODE_ENV='production';assert.equal(m.gatewayScope(),null);await assert.rejects(m.getCashfreeOrder('qa-order'));assert.equal(calls.length,2)
 console.log('PASS sandbox remains separate and sandbox keys cannot be used by production runtime')
}finally{global.fetch=original}
