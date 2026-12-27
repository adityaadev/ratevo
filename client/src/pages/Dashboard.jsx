import QRScanLoader from '../components/QRScanLoader'
import { useState, useEffect } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { businessApi, analyticsApi } from '../services/api'
import { formatDate, cn } from '../utils/helpers'
import { Button } from '../components'
import PlanStatusCard, { billingLink } from '../components/PlanStatusCard'

export default function Dashboard() {
  const { user } = useAuth()
  const [searchParams,setSearchParams]=useSearchParams()
  const requestedBusiness=searchParams.get('business_id')
  const [businesses,setBusinesses]=useState([])
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState(null)
  const [reload,setReload]=useState(0)
  const [report,setReport]=useState(null)
  const business=requestedBusiness?businesses.find(item=>item.id===requestedBusiness):businesses[0]
  const businessId=business?.id
  const reportReady=!!report && report.id===businessId && !report.loading
  const stats=reportReady?report.stats:null, recentActivity=reportReady?report.recentActivity||[]:[]
  const selectBusiness=id=>{const next=new URLSearchParams(searchParams);next.set('business_id',id);setSearchParams(next)}
  useEffect(()=>{
    let active=true;setLoading(true);setError(null)
    businessApi.getAll().then(items=>{if(!Array.isArray(items))throw Error('Invalid businesses');if(active)setBusinesses(items)})
      .catch(()=>{if(active)setError('Could not load your businesses.')}).finally(()=>{if(active)setLoading(false)})
    return()=>{active=false}
  },[reload])
  useEffect(()=>{
    let active=true
    if(!businessId)return
    setReport({id:businessId,loading:true})
    analyticsApi.get(businessId).then(value=>{if(active)setReport({id:businessId,stats:value.stats,recentActivity:value.recentActivity,loading:false})})
      .catch(err=>{if(active)setReport({id:businessId,loading:false,locked:err.status===402,error:true})})
    return()=>{active=false}
  },[businessId,reload])

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[calc(100dvh-7rem)] sm:min-h-0 sm:h-64">
        <QRScanLoader label="Loading dashboard" />
      </div>
    )
  }

  if(error)return <div className="card p-4 sm:p-6" role="alert">{error} <Button variant="secondary" onClick={()=>setReload(x=>x+1)}>Retry</Button></div>
  if(!business&&businesses.length>0)return <div className="card p-4 sm:p-6"><p className="mb-3">Choose one of your businesses.</p><select aria-label="Dashboard business" className="input" value="" onChange={e=>selectBusiness(e.target.value)}><option value="" disabled>Choose business</option>{businesses.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
  if (!business) {
    return (
      <div className="max-w-3xl mx-auto">
        <div className="text-center py-16">
          <svg className="mx-auto h-16 w-16 text-[var(--text-subtle)]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
          </svg>
          <h2 className="mt-4 text-heading-md font-semibold text-white">No business yet</h2>
          <p className="mt-2 text-[var(--text-muted)]">Create your first business to start collecting reviews</p>
          <Button variant="primary" size="lg" asChild className="mt-6">
            <Link to="/dashboard/business">Create Business</Link>
          </Button>
        </div>
      </div>
    )
  }

  const statCards = stats ? [
    { label: 'QR Scans', value: stats.totalScans, icon: QrCodeIcon },
    { label: 'Ratings Submitted', value: stats.totalRatings, icon: StarIcon },
    { label: 'Reviews Generated', value: stats.totalGenerated, icon: DocumentIcon },
    { label: 'Google Clicks', value: stats.totalClicks, icon: ArrowIcon },
    { label: 'Avg Rating', value: stats.avgRating ? stats.avgRating.toFixed(1) : '—', icon: ChartIcon },
  ] : []

  return (
    <div className="max-w-7xl mx-auto">
      <div className="mb-4 sm:mb-8">
        <h1 className="text-heading-lg font-bold text-white">Dashboard</h1>
        <p className="text-[var(--text-muted)]">Welcome back, {user?.email?.split('@')[0]}</p>
      </div>

      <div className="mb-6 space-y-4">
        {businesses.length>1&&<div className="max-w-sm"><label htmlFor="dashboard-business" className="label">Dashboard business</label><select id="dashboard-business" className="input" value={businessId} onChange={e=>selectBusiness(e.target.value)}>{businesses.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></div>}
        <PlanStatusCard business={business}/>
      </div>
      {stats?<div className="grid grid-cols-1 min-[390px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-5 gap-3 sm:gap-4 mb-4 sm:mb-8">
        {statCards.map((stat) => <StatCard key={stat.label} {...stat} />)}
      </div>:<div className="card mb-6 p-4 text-sm text-[var(--text-muted)]" role="status">
        {!reportReady?'Loading analytics…':report?.locked?<>Analytics is paused for this business. <Link className="underline text-white" to={billingLink(businessId)}>Upgrade plan</Link></>:'Analytics could not be loaded. No usage estimate is available.'}
      </div>}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <div className="card">
          <div className="p-4 sm:p-6 border-b border-[var(--border)]">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-white">Recent Activity</h2>
              <Link to={"/dashboard/analytics?business_id="+encodeURIComponent(businessId)} className="text-sm text-white hover:opacity-70">View all</Link>
            </div>
          </div>
          <div className="divide-y divide-[var(--border)]">
            {!stats ? <div className="p-4 sm:p-6 text-center text-[var(--text-muted)]">Activity unavailable</div> : recentActivity.length === 0 ? (
              <div className="p-4 sm:p-6 text-center text-[var(--text-muted)]">No recent activity</div>
            ) : (
              recentActivity.slice(0, 10).map((activity, index) => (
                <ActivityItem key={index} activity={activity} />
              ))
            )}
          </div>
        </div>

        <div className="card">
          <div className="p-4 sm:p-6 border-b border-[var(--border)]">
            <h2 className="text-lg font-semibold text-white">Quick Actions</h2>
          </div>
          <div className="p-4 sm:p-6 space-y-3">
            <Button variant="secondary" width="full" asChild>
              <Link to={"/dashboard/qr?business_id="+encodeURIComponent(businessId)} className="flex items-center justify-start gap-3 w-full">
                <QrCodeIcon className="w-5 h-5" />
                <span>View & Download QR Code</span>
              </Link>
            </Button>
            <Button variant="secondary" width="full" asChild>
              <Link to="/dashboard/business" className="flex items-center justify-start gap-3 w-full">
                <BuildingIcon className="w-5 h-5" />
                <span>Edit Business Details</span>
              </Link>
            </Button>
            <Button variant="secondary" width="full" asChild>
              <Link to={"/dashboard/analytics?business_id="+encodeURIComponent(businessId)} className="flex items-center justify-start gap-3 w-full">
                <ChartIcon className="w-5 h-5" />
                <span>View Full Analytics</span>
              </Link>
            </Button>
            <Button variant="secondary" width="full" asChild>
              <Link to={"/dashboard/settings?tab=account&business_id="+encodeURIComponent(businessId)} className="flex items-center justify-start gap-3 w-full">
                <SettingsIcon className="w-5 h-5" />
                <span>Account Settings</span>
              </Link>
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

function StatCard({ label, value, icon: Icon }) {
  return (
    <div className="card p-4 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm min-[390px]:max-sm:text-xs font-medium text-[var(--text-muted)] break-words">{label}</p>
          <p className="mt-1 text-xl sm:text-2xl font-bold text-white mono break-words">{value}</p>
        </div>
        <div className="p-2 sm:p-3 rounded-xl bg-white/5 shrink-0">
          <Icon className="w-5 h-5 sm:w-6 sm:h-6 text-white" />
        </div>
      </div>
    </div>
  )
}

function ActivityItem({ activity }) {
  const icons = {
    qr_scan: QrCodeIcon,
    rating_submitted: StarIcon,
    review_generated: DocumentIcon,
    google_review_clicked: ArrowIcon,
  }
  const Icon = icons[activity.event_type] || DocumentIcon
  
  const labels = {
    qr_scan: 'QR code scanned',
    rating_submitted: `Rated ${activity.rating} stars`,
    review_generated: 'Review generated',
    google_review_clicked: 'Clicked "Review on Google"',
  }

  return (
    <div className="p-3 sm:p-4 flex items-center gap-3 hover:bg-white/5 transition-colors duration-fast">
      <div className="p-2 bg-white/5 rounded-lg text-white shrink-0">
        <Icon className="w-5 h-5" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-white break-words">{labels[activity.event_type] || activity.event_type}</p>
        <p className="text-xs text-[var(--text-subtle)] mono">{formatDate(activity.created_at)}</p>
      </div>
      {activity.rating && (
        <span className="text-sm font-medium text-white mono">{activity.rating}★</span>
      )}
    </div>
  )
}

function QrCodeIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 3v2m6-2v2M9 19v2m6-2v2M5 9H3m2 6H3m18-6h-2m2 6h-2M7 19h10a2 2 0 002-2V7a2 2 0 00-2-2H7a2 2 0 00-2 2v10a2 2 0 002 2zM9 9h6v6H9V9z" /></svg>
}
function StarIcon({ className }) {
  return <svg className={className} fill="currentColor" viewBox="0 0 20 20" aria-hidden="true"><path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" /></svg>
}
function DocumentIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
}
function ArrowIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
}
function ChartIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" /></svg>
}
function BuildingIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" /></svg>
}
function SettingsIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
}