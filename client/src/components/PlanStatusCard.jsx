import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { billingApi, businessApi } from '../services/api'
import { Button } from './Button'
import { BILLING_CONFIG } from '../config/billing'

const DAY_MS = 86400000
const parseTime = value => value == null ? null : Number.isFinite(Date.parse(value)) ? Date.parse(value) : null
export const billingLink = businessId => '/dashboard/settings?tab=billing'+(businessId?'&business_id='+encodeURIComponent(businessId):'')
export function countdown(ms) {
  const seconds=Math.max(0,Math.ceil(ms/1000))
  const d=Math.floor(seconds/86400),h=Math.floor(seconds%86400/3600),m=Math.floor(seconds%3600/60)
  return d ? d+'d '+h+'h '+m+'m' : h ? h+'h '+m+'m' : m ? m+'m '+seconds%60+'s' : seconds+'s'
}
function formatExpiry(ms) {
  return new Intl.DateTimeFormat(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'}).format(new Date(ms))
}
function planView(s,now) {
  const trial=parseTime(s.trial_ends_at), paid=parseTime(s.paid_until)
  const kind=s.plan_kind || (paid!==null&&['active','grace','expired'].includes(s.subscription_status)?'paid':trial!==null&&paid===null?'trial':'unknown')
  const expiry=parseTime(s.access_expires_at) ?? (kind==='trial'?trial:kind==='paid'?paid:null)
  const remaining=expiry===null?null:Math.max(0,expiry-now)
  let status=s.subscription_status
  if(kind==='trial'&&expiry!==null)status=remaining>0?'trial':'expired'
  if(kind==='paid'&&expiry!==null&&remaining===0&&status==='active')status='renewal-due'
  const name=kind==='trial'?'7-day free trial':kind==='paid'?(BILLING_CONFIG.plans[s.subscription_plan]?.name||'Paid subscription'):'Plan status unavailable'
  return {kind,expiry,remaining,status,name,legacyGrace:status==='grace'&&parseTime(s.access_expires_at)===null}
}
function bounded(promise) {
  let timer
  return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Billing timed out')),15000)})]).finally(()=>clearTimeout(timer))
}
export default function PlanStatusCard({ business }) {
  const [state,setState]=useState(null)
  const [error,setError]=useState(false)
  const [reload,setReload]=useState(0)
  const [,setTick]=useState(0)
  const id=business?.id
  // Do not call the legacy GET route to lazily initialize old missing trials.
  const missingDates=business?.trial_ends_at===null&&business?.paid_until===null
  useEffect(()=>{
    let active=true,inFlight=false
    setError(false)
    if(!id||missingDates)return
    const refresh=async()=>{
      if(inFlight)return
      inFlight=true
      try {
        const value=await bounded(billingApi.getStatus(id))
        if(!value||value.business_id!==id)throw Error('Billing status scope mismatch')
        if(active){const parsed=parseTime(value.server_time);setState({id,value,base:parsed??Date.now(),stamp:performance.now(),serverClock:parsed!==null});setError(false)}
      }catch{if(active)setError(true)}
      finally{inFlight=false}
    }
    refresh()
    const interval=setInterval(refresh,60000)
    window.addEventListener('focus',refresh)
    return()=>{active=false;clearInterval(interval);window.removeEventListener('focus',refresh)}
  },[id,missingDates,reload])
  useEffect(()=>{const timer=setInterval(()=>setTick(x=>x+1),1000);return()=>clearInterval(timer)},[])
  const loaded=state?.id===id&&!missingDates
  const s=loaded?state.value:null
  const v=s?planView(s,state.base+Math.max(0,performance.now()-state.stamp)):null
  const billingEnabled=import.meta.env.VITE_BILLING_UI_ENABLED!=='false'
  const href=billingEnabled?billingLink(id):'/contact'
  const expired=v?.status==='expired',soon=v?.kind==='trial'&&v.remaining>0&&v.remaining<=2*DAY_MS
  const badge=v?.status==='trial'?'Trial active':v?.status==='active'?'Active':v?.status==='grace'?(v.legacyGrace?'Legacy grace — paid period ended':'Paid grace period'):v?.status==='renewal-due'?'Renewal due':expired?'Ended':'Status unavailable'
  const lockActive=s?.trial_lock_enforced===true
  return <section className="card p-4 sm:p-6 space-y-4" aria-label="Current plan">
    <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-3">
      <div className="min-w-0"><p className="text-sm font-medium text-[var(--text-muted)]">Current plan</p>
        <h2 className="mt-1 text-xl sm:text-2xl font-semibold text-white">{v?.name||(missingDates?'Trial deadline not configured':error?'Plan status unavailable':'Loading plan…')}</h2>
        <p className="text-xs mt-1 text-[var(--text-muted)] break-words">{business?.name}</p></div>
      {v&&<span className="self-start rounded-full border border-[var(--border)] bg-white/5 px-3 py-1 text-xs font-medium text-white">{badge}</span>}
    </div>
    {v&&v.expiry!==null&&<div>
      <div className="flex flex-wrap items-baseline justify-between gap-2"><span className="text-sm text-[var(--text-muted)]">Time remaining</span><span className="text-xl font-semibold text-white tabular-nums" aria-label="Countdown">{countdown(v.remaining)}</span></div>
      {v.kind==='trial'&&<div className="mt-2 h-2 rounded-full bg-white/10 overflow-hidden" role="meter" aria-label="Trial time remaining" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.max(0,Math.min(1,v.remaining/(7*DAY_MS)))*100)}><div className="h-full bg-white rounded-full" style={{width:(Math.max(0,Math.min(1,v.remaining/(7*DAY_MS)))*100)+'%'}} /></div>}
      <p className="mt-3 text-sm text-[var(--text-muted)]">{v.kind==='trial'?'Trial ends':v.status==='grace'?(v.legacyGrace?'Paid period ended':'Grace ends'):'Plan expires'}: <time className="text-white break-words" dateTime={new Date(v.expiry).toISOString()}>{formatExpiry(v.expiry)}</time></p>
      {!state.serverClock&&<p className="mt-1 text-xs text-[var(--text-muted)]">Countdown uses this device’s clock.</p>}
    </div>}
    {!v&&(missingDates||error)&&<div role="status" className="text-sm text-[var(--text-muted)]">{missingDates?'Trial deadline not configured. Your existing access is not changed by this display. Contact support.':'Plan timing could not be confirmed. Check Billing or contact support.'}{error&&<button className="ml-2 underline text-white" type="button" onClick={()=>setReload(x=>x+1)}>Retry</button>}</div>}
    {error&&v&&<p className="text-xs text-[var(--text-muted)]">Last verified status; unable to refresh. <button type="button" className="underline text-white" onClick={()=>setReload(x=>x+1)}>Retry</button></p>}
    {soon&&<p role="status" className="rounded-xl border border-yellow-500/30 bg-yellow-500/10 p-3 text-sm text-yellow-100">Your trial ends within 48 hours. Choose a plan to continue.</p>}
    {expired&&<p role="status" className="rounded-xl border border-yellow-500/30 bg-yellow-500/10 p-3 text-sm text-yellow-100">{v.kind==='trial'?'Your free trial has ended.':'Your paid plan has ended.'} {lockActive?'Paid tools need verified active access; Billing and Settings remain available.':'Choose a plan or contact support. Your existing access is not changed by this display.'}</p>}
    <Button asChild width="full" variant={expired||soon?'primary':'secondary'}><Link to={href}>{v?.kind==='paid'&&!expired?'Manage plan':billingEnabled?'Upgrade plan':'Contact support'}</Link></Button>
  </section>
}
export function ProfilePlanPanel({requestedBusinessId}) {
  const [businesses,setBusinesses]=useState(null),[selected,setSelected]=useState(requestedBusinessId||''),[error,setError]=useState(false),[reload,setReload]=useState(0)
  useEffect(()=>{let active=true;bounded(businessApi.getAll()).then(items=>{if(!Array.isArray(items))throw Error('Invalid businesses list');if(active){setBusinesses(items);setError(false)}}).catch(()=>{if(active)setError(true)});return()=>{active=false}},[reload])
  useEffect(()=>setSelected(requestedBusinessId||''),[requestedBusinessId])
  if(error)return <div className="card p-4" role="status">Could not load your plans. <button type="button" className="underline" onClick={()=>setReload(x=>x+1)}>Retry</button></div>
  if(!businesses)return <p role="status" className="text-sm text-[var(--text-muted)]">Loading businesses…</p>
  if(!businesses.length)return <div className="card p-4"><p className="text-sm text-[var(--text-muted)]">Create a business to see its plan.</p><Link className="mt-2 underline text-sm" to="/dashboard/business">Create business</Link></div>
  const business=selected?businesses.find(b=>b.id===selected):businesses[0]
  return <div className="space-y-3">
    {businesses.length>1||!business?<div><label htmlFor="profile-plan-business" className="label">Plan business</label><select className="input" id="profile-plan-business" value={business?.id||''} onChange={e=>setSelected(e.target.value)}><option value="" disabled>Choose business</option>{businesses.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></div>:null}
    {business?<PlanStatusCard business={business}/>:<p role="status" className="text-sm text-[var(--text-muted)]">Choose one of your businesses to see its plan.</p>}
  </div>
}
