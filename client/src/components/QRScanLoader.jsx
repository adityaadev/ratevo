import { cn } from '../utils/helpers'

export default function QRScanLoader({ label = 'Loading Ratevo', className = '' }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-3 text-center', className)} role={label ? 'status' : undefined} aria-live={label ? 'polite' : undefined}>
      <div className="ratevo-loader relative flex items-center justify-center w-[70px] h-[70px] rounded-2xl overflow-hidden bg-white text-black" aria-hidden="true">
        <svg viewBox="0 0 25 25" className="w-[50px] h-[50px]" shapeRendering="crispEdges" fill="currentColor">
          <path fillRule="evenodd" d="M2 2h7v7H2V2Zm1 1h5v5H3V3Zm1 1h3v3H4V4ZM16 2h7v7h-7V2Zm1 1h5v5h-5V3Zm1 1h3v3h-3V4ZM2 16h7v7H2v-7Zm1 1h5v5H3v-5Zm1 1h3v3H4v-3Z" />
          <path d="M11 2h2v2h-2zm2 4h2v3h-2zm-3 4h2v3h-2zm-6 1h3v2H4zm12 0h3v2h-3zm4 0h3v3h-3zm-8 4h2v3h-2zm3 4h3v2h-3zm4-4h4v2h-4zm2 5h2v3h-2zm-10 1h2v2h-2zm6-6h2v2h-2z" />
        </svg>
        <span className="ratevo-loader-scan" />
      </div>
      {label && <span className="text-sm font-medium text-[var(--text-muted)]">{label}</span>}
    </div>
  )
}
