const ALLOWED_HOSTNAMES = new Set([
  'maps.app.goo.gl',
  'goo.gl',
  'google.com',
  'www.google.com',
  'maps.google.com',
  'g.page',
])

const WRITEREVIEW_HOSTNAMES = new Set([
  'search.google.com',
  'g.page',
])

function isAllowedHostname(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.port && ALLOWED_HOSTNAMES.has(parsed.hostname)
  } catch {
    return false
  }
}

function isAlreadyReviewLink(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.port && WRITEREVIEW_HOSTNAMES.has(parsed.hostname) &&
           (parsed.hostname === 'search.google.com' ? parsed.pathname === '/local/writereview' && !!parsed.searchParams.get('placeid') : /^\/(?:r\/)?[\w-]+\/review\/?$/.test(parsed.pathname))
  } catch {
    return false
  }
}

// Only expose canonical Google review URLs. Legacy/imported rows may predate
// the write validator; never forward an unvalidated destination to a visitor.
export function canonicalGoogleReviewLink(value) {
  if (typeof value !== 'string' || !isAlreadyReviewLink(value.trim())) return null
  const url = new URL(value.trim())
  if (url.hostname === 'search.google.com') {
    const placeId = url.searchParams.get('placeid')
    if (!/^[A-Za-z0-9_-]+$/.test(placeId || '')) return null
    return `https://search.google.com/local/writereview?placeid=${placeId}`
  }
  return `https://g.page${url.pathname}`
}

async function resolveRedirects(url) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5000)
  
  try {
    let current = new URL(url).href
    // Validate every destination before the network request, never after fetch follows it.
    for (let hop = 0; hop <= 5; hop++) {
      if (isAlreadyReviewLink(current)) return current
      if (!isAllowedHostname(current)) throw new Error('Invalid redirect destination')
      const response = await fetch(current, {
        method: 'HEAD',
        redirect: 'manual',
        signal: controller.signal,
      })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        if (!location || hop === 5) throw new Error('Invalid redirect')
        current = new URL(location, current).href
        continue
      }
      if (!response.ok) throw new Error('Unable to resolve short link')
      return current
    }
    throw new Error('Redirect limit exceeded')
  } finally {
    clearTimeout(timeout)
  }
}

function extractPlaceIdComponents(finalUrl) {
  const decoded = decodeURIComponent(finalUrl)
  
  const pattern1 = /!1s0x([0-9a-fA-F]+):0x([0-9a-fA-F]+)/
  const match1 = decoded.match(pattern1)
  if (match1) {
    return { hex1: match1[1], hex2: match1[2] }
  }
  
  const pattern2 = /ftid=0x([0-9a-fA-F]+):0x([0-9a-fA-F]+)/
  const match2 = decoded.match(pattern2)
  if (match2) {
    return { hex1: match2[1], hex2: match2[2] }
  }
  
  return null
}

function buildPlaceId(hex1, hex2) {
  const buffer = Buffer.alloc(20)
  buffer[0] = 0x0a
  buffer[1] = 0x12
  buffer[2] = 0x09
  
  let hex1Value = BigInt('0x' + hex1)
  for (let i = 0; i < 8; i++) {
    buffer[3 + i] = Number(hex1Value & 0xffn)
    hex1Value >>= 8n
  }
  
  buffer[11] = 0x11
  
  let hex2Value = BigInt('0x' + hex2)
  for (let i = 0; i < 8; i++) {
    buffer[12 + i] = Number(hex2Value & 0xffn)
    hex2Value >>= 8n
  }
  
  return buffer.toString('base64url').replace(/=+$/, '')
}

export async function buildReviewLink(mapsUrl) {
  if (!mapsUrl || typeof mapsUrl !== 'string') {
    throw new Error('URL is required')
  }
  
  const trimmed = mapsUrl.trim()
  
  const directReviewLink = canonicalGoogleReviewLink(trimmed)
  if (directReviewLink) return directReviewLink
  
  if (!isAllowedHostname(trimmed)) {
    throw new Error(
      'Invalid Google Maps URL. Please use a link from Google Maps (maps.app.goo.gl, goo.gl, google.com, maps.google.com). ' +
      'Or paste the "Ask for reviews" link from Google Business Profile (g.page/.../review).'
    )
  }
  
  let finalUrl = trimmed
  if (trimmed.startsWith('https://maps.app.goo.gl/') || trimmed.startsWith('https://goo.gl/')) {
    try {
      finalUrl = await resolveRedirects(trimmed)
      const reviewLink = canonicalGoogleReviewLink(finalUrl)
      if (reviewLink) return reviewLink
      if (!isAllowedHostname(finalUrl)) {
        throw new Error('Redirected URL is not a valid Google Maps link')
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new Error('Request timed out while resolving the short link')
      }
      throw new Error('Failed to resolve the short link. Please use the full Google Maps URL instead.')
    }
  }
  
  const components = extractPlaceIdComponents(finalUrl)
  if (!components) {
    throw new Error(
      'Could not extract place ID from the Google Maps link. ' +
      'Please make sure the link points to a specific place. ' +
      'Alternatively, paste the "Ask for reviews" link from Google Business Profile (g.page/.../review).'
    )
  }
  
  const placeId = buildPlaceId(components.hex1, components.hex2)
  return `https://search.google.com/local/writereview?placeid=${placeId}`
}

export { isAlreadyReviewLink, isAllowedHostname }