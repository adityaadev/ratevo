import test from 'node:test'
import assert from 'node:assert/strict'
import { beforeTrafficSend } from '../src/utils/webTrafficAnalytics.mjs'
const p = (url, type = 'pageview') => ({ type, url })
test('allows only public production page views and strips query and fragment', () => {
  for (const path of ['/', '/about', '/pricing', '/how-it-works', '/faq', '/terms', '/privacy', '/refund', '/contact', '/signup', '/login']) {
    assert.deepEqual(beforeTrafficSend(p('https://ratevo.site' + path + '?secret=abc#token'), {}), p('https://ratevo.site' + path))
  }
  assert.deepEqual(beforeTrafficSend(p('https://www.ratevo.site/'), {}), p('https://www.ratevo.site/'))
})
test('rejects private paths, other origins, custom events and privacy signals', () => {
  for (const path of ['/dashboard', '/dashboard/settings', '/r/example', '/review/example', '/billing', '/payment', '/verify-otp', '/unknown']) {
    assert.equal(beforeTrafficSend(p('https://ratevo.site' + path), {}), null)
  }
  for (const url of ['http://ratevo.site/', 'https://example.com/', 'https://ratevo.vercel.app/', 'https://ratevo.site:444/', 'invalid']) {
    assert.equal(beforeTrafficSend(p(url), {}), null)
  }
  assert.equal(beforeTrafficSend(p('https://ratevo.site/', 'event'), {}), null)
  assert.equal(beforeTrafficSend(p('https://ratevo.site/'), { doNotTrack: '1' }), null)
  assert.equal(beforeTrafficSend(p('https://ratevo.site/'), { globalPrivacyControl: true }), null)
})
