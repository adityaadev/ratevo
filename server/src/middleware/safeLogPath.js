// Request paths may contain bearer capabilities; query strings never belong in logs.
export function safeLogPath(rawPath) {
  const path = String(rawPath || '').split('?', 1)[0].replace(/[\r\n]/g, '')
  return path
    .replace(/(\/api\/review\/(?:session|generate)\/)[^/]+/gi, '$1[REDACTED]')
    .replace(/(\/r\/[^/]+\/)[^/]+/gi, '$1[REDACTED]')
}
