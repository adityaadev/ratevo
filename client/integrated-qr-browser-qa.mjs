import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
const origin='http://127.0.0.1:5245'
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','5245','--strictPort'],{stdio:'ignore',windowsHide:true})
const delay=ms=>new Promise(r=>setTimeout(r,ms))
let browser
try{
 for(let i=0;i<50;i++){try{if((await fetch(origin)).ok)break}catch{};await delay(300)}
 browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true})
 for(const width of [320,390,1280]){
  const c=await browser.newContext({viewport:{width,height:720}}),events=[]
  const biz={id:'synthetic-qr',name:'Synthetic Cafe',category:'Cafe',slug:'demo',google_review_url:'https://search.google.com/local/writereview?placeid=synthetic'}
  await c.route('**/*',async r=>{
   const u=new URL(r.request().url()),p=u.pathname,m=r.request().method(),headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'}
   if(u.origin===origin)return r.continue()
   if(u.hostname==='fonts.googleapis.com')return r.fulfill({status:200,body:'',contentType:'text/css'})
   if(u.hostname==='search.google.com')return r.fulfill({status:200,body:'Synthetic Google handoff'})
   if(m==='OPTIONS')return r.fulfill({status:204,headers})
   if(u.hostname!=='127.0.0.1'||u.port!=='4001')return r.abort()
   if(p.includes('/review/public/business/')){await delay(250);return r.fulfill({status:200,json:biz,headers})}
   if(p.includes('/review/start/')){events.push('start');return r.fulfill({status:200,json:{session_id:'mock-session',business_id:biz.id},headers})}
   if(p.includes('/review/generate/')){events.push('generate');await delay(1800);return r.fulfill({status:200,json:{generated_review:'The staff were helpful.'},headers})}
   if(p.includes('/review/session/'))return r.fulfill({status:200,json:{business_id:biz.id,rating:5,feedback_data:['helpful_staff'],customer_text:'',generated_review:'The staff were helpful.'},headers})
   return r.fulfill({status:204,headers})
  })
  const p=await c.newPage(),errors=[]
  p.setDefaultTimeout(7000); p.on('pageerror',e=>errors.push(e.message))
  await p.goto(origin+'/r/demo',{waitUntil:'domcontentloaded'})
  await p.getByRole('button',{name:'5 stars'}).click()
  assert.equal(await p.getByRole('checkbox').count(),8)
  await p.getByText('Helpful staff',{exact:true}).click(); assert.ok(await p.getByRole('checkbox',{name:'Helpful staff'}).isChecked())
  await p.getByRole('button',{name:'Draft with AI'}).click()
  await p.getByText(/Drafting your review/).waitFor()
  const b=await p.locator('.ratevo-loader').boundingBox()
  assert.ok(Math.abs(b.y+b.height/2-360)<6,'loader centered vertically')
  await p.getByRole('heading',{name:'Your review draft'}).waitFor()
  assert.equal(await p.locator('textarea').inputValue(),'The staff were helpful.')
  await p.locator('textarea').fill('Edited synthetic draft.')
  const popupPromise=p.waitForEvent('popup')
  await p.getByRole('button',{name:/Google Review/i}).click()
  const popup=await popupPromise
  await popup.waitForLoadState('domcontentloaded')
  assert.equal(new URL(popup.url()).hostname,'search.google.com')
  await popup.close()
  assert.deepEqual(events,['start','generate'])
  assert.equal(errors.length,0,errors.join(';'))
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  console.log('PASS QR rating, 8 details, centered loading, draft edit, intercepted Google handoff',width)
  await c.close()
 }
} finally { await browser?.close();server.kill() }
