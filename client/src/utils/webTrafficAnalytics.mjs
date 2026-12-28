const publicPaths = new Set([
  '/', '/about', '/pricing', '/how-it-works', '/faq', '/terms',
  '/privacy', '/refund', '/contact', '/signup', '/login',
])
const productionHosts = new Set(['ratevo.site', 'www.ratevo.site'])

export function beforeTrafficSend(event, navigatorLike = globalThis.navigator) {
  if (navigatorLike?.globalPrivacyControl === true ||
      navigatorLike?.doNotTrack === '1' ||
      navigatorLike?.msDoNotTrack === '1' ||
      globalThis.doNotTrack === '1') return null
  if (event?.type !== 'pageview' || typeof event.url !== 'string') return null
  try {
    const url = new URL(event.url)
    if (url.protocol !== 'https:' || !productionHosts.has(url.hostname) ||
        url.port || url.username || url.password || !publicPaths.has(url.pathname)) return null
    url.search = ''
    url.hash = ''
    return { ...event, url: url.href }
  } catch {
    return null
  }
}
