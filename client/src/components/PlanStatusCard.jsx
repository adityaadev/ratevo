import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { billingApi, businessApi } from '../services/api'
import { Button } from './Button'
import { BILLING_CONFIG } from '../config/billing'
import { useAuth } from '../hooks/useAuth'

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
  const name=kind==='trial'?'7-Day Free Trial':kind==='paid'?(BILLING_CONFIG.plans[s.subscription_plan]?.name||'Paid subscription'):'Plan status unavailable'
  return {kind,expiry,remaining,status,name,now,durationDays:kind==='trial'?7:(BILLING_CONFIG.plans[s.subscription_plan]?.intervalDays||null),legacyGrace:status==='grace'&&parseTime(s.access_expires_at)===null}
}
function bounded(promise) {
  let timer
  return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Billing timed out')),15000)})]).finally(()=>clearTimeout(timer))
}
function PlanCountdown({ view, serverClock }) {
  if(!view||view.expiry===null)return null
  const fraction=view.durationDays?Math.max(0,Math.min(1,view.remaining/(view.durationDays*DAY_MS))):null
  const percent=fraction===null?null:Math.round(fraction*100)
  const radius=29,length=2*Math.PI*radius
  return <div className="flex items-center gap-4 min-w-0">
    {percent!==null&&<div className="relative w-[74px] h-[74px] shrink-0" role="meter" aria-label={view.kind==='trial'?'Trial time remaining':'Plan time remaining'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <svg viewBox="0 0 74 74" className="w-full h-full -rotate-90" aria-hidden="true">
        <circle cx="37" cy="37" r={radius} fill="none" stroke="currentColor" strokeWidth="5" className="text-white/10"/>
        <circle cx="37" cy="37" r={radius} fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeDasharray={length} strokeDashoffset={length*(1-fraction)} className="text-white"/>
      </svg>
      <span aria-hidden="true" className="absolute inset-0 grid place-content-center font-semibold text-sm tabular-nums text-white">{percent}%</span>
    </div>}
    <div className="flex-1 min-w-0">
      <span className="block text-sm text-[var(--text-muted)]">Time remaining</span>
      <span className="block text-xl font-semibold text-white tabular-nums" aria-label="Countdown">{countdown(view.remaining)}</span>
      <p className="mt-1 text-xs text-[var(--text-muted)] leading-relaxed">{view.kind==='trial'?'Trial ends':view.status==='grace'?(view.legacyGrace?'Paid period ended':'Grace ends'):'Plan expires'}: <time className="text-white break-words" dateTime={new Date(view.expiry).toISOString()}>{formatExpiry(view.expiry)}</time></p>
      {!serverClock&&<p className="mt-1 text-xs text-[var(--text-muted)]">Countdown uses this device's clock.</p>}
    </div>
  </div>
}
function LegacyTrialNotice({ business, status, view }) {
  const {user}=useAuth()
  const notice=status?.legacy_trial_notice
  const start=parseTime(notice?.start_at),expiry=parseTime(notice?.expires_at)
  const eligible=!!user?.id&&!!business?.id&&notice?.business_id===business.id&&notice?.owner_id===user.id&&
    status?.business_id===business.id&&status?.paid_until===null&&parseTime(status.server_time)!==null&&notice?.acknowledged===false&&
    view?.kind==='trial'&&view?.status==='trial'&&view.remaining>0&&start!==null&&expiry!==null&&
    expiry-start===7*DAY_MS&&expiry===view.expiry&&start<=view.now
  const key=eligible?user.id+':'+business.id+':'+expiry:null
  return key?<LegacyTrialDialog key={key} business={business} notice={notice} view={view}/>:null
}
function LegacyTrialDialog({business,notice,view}) {
  const dialog=useRef(null),alive=useRef(true),busy=useRef(false)
  const [acknowledged,setAcknowledged]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState(false)
  useEffect(()=>{
    alive.current=true
    const node=dialog.current
    if(node&&!node.open)node.showModal()
    return()=>{alive.current=false;if(node?.open)node.close()}
  },[])
  const acknowledge=async()=>{
    if(busy.current)return
    busy.current=true;setSaving(true);setError(false)
    try {
      const result=await bounded(billingApi.acknowledgeLegacyTrial(business.id))
      if(result?.business_id!==business.id||result?.acknowledged!==true)throw Error('Invalid notice acknowledgement')
      if(alive.current){setAcknowledged(true);if(dialog.current?.open)dialog.current.close()}
    }catch{if(alive.current)setError(true)}
    finally{busy.current=false;if(alive.current)setSaving(false)}
  }
  if(acknowledged)return null
  return <dialog ref={dialog} aria-labelledby="legacy-trial-title" aria-describedby="legacy-trial-copy"
    onCancel={e=>{e.preventDefault();acknowledge()}}
    className="w-[calc(100%-2rem)] max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto m-auto rounded-2xl border border-white/15 bg-[var(--surface)] text-white p-5 sm:p-7 backdrop:bg-black/75">
      <div className="flex justify-between items-start gap-3">
        <p className="text-xs uppercase tracking-widest text-[var(--text-muted)]">Ratevo • Existing business</p>
        <button type="button" className="shrink-0 -mt-2 -mr-2 w-11 h-11 rounded-xl hover:bg-white/10 text-[var(--text-muted)]" aria-label="Dismiss free trial notice" disabled={saving} onClick={acknowledge}>✕</button>
      </div>
      <h2 id="legacy-trial-title" className="mt-1 text-2xl font-semibold tracking-tight">Your 7-Day Free Trial is ready</h2>
      <p className="mt-2 text-sm font-medium break-words">{business.name}</p>
      <p id="legacy-trial-copy" className="mt-3 text-sm leading-relaxed text-[var(--text-muted)]">Your free trial started on <time dateTime={notice.start_at} className="text-white">{formatExpiry(parseTime(notice.start_at))}</time>. It is already running. Selecting Start or dismissing this notice does not change the end date.</p>
      <div className="mt-4 rounded-xl p-3 border border-white/10 bg-white/5"><PlanCountdown view={view} serverClock={true}/></div>
      {error&&<p role="alert" className="mt-3 text-sm text-white">We could not save your acknowledgement. Please try again.</p>}
      <Button className="mt-5" width="full" loading={saving} onClick={acknowledge}>Start your free trial</Button>
      <p className="mt-3 text-xs text-[var(--text-muted)] text-center">No payment or automatic renewal.</p>
    </dialog>
}
export function BillingPlanExtras({business,status}) {
  const clock=useRef(null)
  const [,tick]=useState(0)
  if(clock.current?.status!==status){const parsed=parseTime(status?.server_time);clock.current={status,base:parsed??Date.now(),stamp:performance.now(),serverClock:parsed!==null}}
  useEffect(()=>{const timer=setInterval(()=>tick(x=>x+1),1000);return()=>clearInterval(timer)},[])
  if(!status||!business?.id||status.business_id!==business.id)return null
  const view=planView(status,clock.current.base+Math.max(0,performance.now()-clock.current.stamp))
  const expired=view.status==='expired'||view.status==='renewal-due'
  const liveStatus=view.status==='trial'?'Trial active':view.status==='active'?'Active':view.status==='grace'?'Grace period':view.status==='renewal-due'?'Renewal due':view.status==='expired'?'Expired':'Status unavailable'
  return <><div className="flex flex-wrap items-center gap-2"><span className="text-[var(--text-muted)]">Status:</span><span className="px-3 py-1 rounded-full text-xs font-medium bg-white/10 text-white">{view.expiry===null?'Timing not configured':liveStatus}</span></div><div className="flex flex-wrap items-center gap-2"><span className="text-[var(--text-muted)]">Plan:</span><span className="font-medium text-white">{view.expiry===null?'Not configured':view.name}</span></div><PlanCountdown view={view} serverClock={clock.current.serverClock}/>{expired&&<p role="status" className="mt-2 text-sm text-yellow-100">{view.kind==='trial'?'Your free trial has ended.':'Your paid plan has ended.'} Choose a plan to continue.</p>}<LegacyTrialNotice business={business} status={status} view={view}/></>
}
export default function PlanStatusCard({ business, showAction=true }) {
  const [state,setState]=useState(null)
  const [error,setError]=useState(false)
  const [reload,setReload]=useState(0)
  const [,setTick]=useState(0)
  const id=business?.id
  // Status is a read-only server snapshot, including the fixed legacy notice.
  const missingDates=business?.trial_ends_at==null&&business?.paid_until==null
  useEffect(()=>{
    let active=true,inFlight=false
    setError(false)
    if(!id)return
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
  const loaded=state?.id===id
  const s=loaded?state.value:null
  const v=s?planView(s,state.base+Math.max(0,performance.now()-state.stamp)):null
  const href=billingLink(id)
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
    {v&&<PlanCountdown view={v} serverClock={state.serverClock}/>}
    {v&&<LegacyTrialNotice business={business} status={s} view={v}/>}
    {!v&&(missingDates||error)&&<div role="status" className="text-sm text-[var(--text-muted)]">{missingDates?'Trial deadline not configured. Your existing access is not changed by this display. Contact support.':'Plan timing could not be confirmed. Check Billing or contact support.'}{error&&<button className="ml-2 underline text-white" type="button" onClick={()=>setReload(x=>x+1)}>Retry</button>}</div>}
    {error&&v&&<p className="text-xs text-[var(--text-muted)]">Last verified status; unable to refresh. <button type="button" className="underline text-white" onClick={()=>setReload(x=>x+1)}>Retry</button></p>}
    {soon&&<p role="status" className="rounded-xl border border-yellow-500/30 bg-yellow-500/10 p-3 text-sm text-yellow-100">Your trial ends within 48 hours. Choose a plan to continue.</p>}
    {expired&&<p role="status" className="rounded-xl border border-yellow-500/30 bg-yellow-500/10 p-3 text-sm text-yellow-100">{v.kind==='trial'?'Your free trial has ended.':'Your paid plan has ended.'} {lockActive?'Paid tools need verified active access; Billing and Settings remain available.':'Choose a plan or contact support. Your existing access is not changed by this display.'}</p>}
    {showAction&&<Button asChild width="full" variant={expired||soon?'primary':'secondary'}><Link to={href}>{v?.kind==='paid'&&!expired?'Manage plan':'Upgrade plan'}</Link></Button>}
  </section>
}
export function ProfilePlanPanel({requestedBusinessId,showAction=true,onBusinessChange}) {
  const [businesses,setBusinesses]=useState(null),[selected,setSelected]=useState(requestedBusinessId||''),[error,setError]=useState(false),[reload,setReload]=useState(0)
  useEffect(()=>{let active=true;bounded(businessApi.getAll()).then(items=>{if(!Array.isArray(items))throw Error('Invalid businesses list');if(active){setBusinesses(items);setError(false)}}).catch(()=>{if(active)setError(true)});return()=>{active=false}},[reload])
  useEffect(()=>setSelected(requestedBusinessId||''),[requestedBusinessId])
  if(error)return <div className="card p-4" role="status">Could not load your plans. <button type="button" className="underline" onClick={()=>setReload(x=>x+1)}>Retry</button></div>
  if(!businesses)return <p role="status" className="text-sm text-[var(--text-muted)]">Loading businesses…</p>
  if(!businesses.length)return <div className="card p-4"><p className="text-sm text-[var(--text-muted)]">Create a business to see its plan.</p><Link className="mt-2 underline text-sm" to="/dashboard/business">Create business</Link></div>
  const business=selected?businesses.find(b=>b.id===selected):businesses[0]
  return <div className="space-y-3">
    {businesses.length>1||!business?<div><label htmlFor="profile-plan-business" className="label">Plan business</label><select className="input" id="profile-plan-business" value={business?.id||''} onChange={e=>{setSelected(e.target.value);onBusinessChange?.(e.target.value)}}><option value="" disabled>Choose business</option>{businesses.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></div>:null}
    {business?<PlanStatusCard business={business} showAction={showAction}/>:<p role="status" className="text-sm text-[var(--text-muted)]">Choose one of your businesses to see its plan.</p>}
  </div>
}
