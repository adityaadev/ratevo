export const SITE_URL = 'https://ratevo.site'
export const SOCIAL_IMAGE = `${SITE_URL}/og-ratevo.png`

export const PUBLIC_PAGES = {
  '/': { title: 'Ratevo | QR Feedback & Google Review SaaS for Local Businesses', description: 'Ratevo is a QR-based customer feedback and Google review drafting SaaS for local businesses, built by Aditya Singh under XOIEX. Start a 7-day free trial.' },
  '/about': { title: 'About Ratevo | Built by Aditya Singh under XOIEX', description: 'Meet Ratevo, the QR-based customer feedback and Google review drafting SaaS built by Aditya Singh under XOIEX. Learn about the product and its official website.' },
  '/pricing': { title: 'Ratevo Pricing & 7-Day Free Trial', description: 'Compare Ratevo monthly and yearly plans for QR feedback, AI-assisted review drafts and analytics. Start a 7-day free trial when you create your business.' },
  '/how-it-works': { title: 'How Ratevo Works | QR Feedback & Review Drafts', description: 'Create your business profile, share a QR code, collect real feedback and let customers edit and submit their own Google reviews. See the Ratevo workflow.' },
  '/faq': { title: 'Ratevo FAQ | Feedback QR Codes & Google Reviews', description: 'Find answers about business setup, QR codes, customer feedback, editable AI review drafts and Ratevo billing. Customers control what they post.' },
  '/terms': { title: 'Terms of Service | Ratevo', description: 'Read the Ratevo terms of service, including account responsibilities, AI-generated content, acceptable use and service limitations.' },
  '/privacy': { title: 'Privacy Policy | Ratevo', description: 'Understand what Ratevo collects, how account and review-session information is used, data retention and privacy rights.' },
  '/refund': { title: 'Refund and Cancellation Policy | Ratevo', description: 'Read Ratevo\'s refund and cancellation policy, service delivery terms and how to request support with billing or refunds.' },
  '/contact': { title: 'Contact Ratevo | Product & Account Support', description: 'Contact Ratevo by Xoiex for business setup, QR feedback, account and billing support. Find the available contact channels and service hours.' },
}

const PRIVATE_PAGES = {
  '/login': 'Sign in | Ratevo', '/signup': 'Create an Account | Ratevo', '/verify-otp': 'Verify Your Account | Ratevo',
}
export const normalizePath = (path) => (path || '/').replace(/\/+$|^\s+|\s+$/g, '') || '/'
export function getSeo(path) {
  const normalized = normalizePath(path)
  const page = Object.hasOwn(PUBLIC_PAGES, normalized) ? PUBLIC_PAGES[normalized] : null
  if (page) return { ...page, indexable: true, canonical: `${SITE_URL}${normalized}`, image: SOCIAL_IMAGE, structuredData: normalized === '/' ? HOME_STRUCTURED_DATA : normalized === '/about' ? ABOUT_STRUCTURED_DATA : null }
  const title = PRIVATE_PAGES[normalized] || (normalized.startsWith('/dashboard') ? 'Dashboard | Ratevo' : normalized.startsWith('/billing/') ? 'Billing | Ratevo' : normalized.startsWith('/r/') ? 'Customer Feedback | Ratevo' : 'Page Not Found | Ratevo')
  return { title, description: 'Ratevo by Xoiex.', indexable: false, canonical: null, image: null, structuredData: null }
}

// Stable identifiers tie the official domain, product and creator together without
// inventing ratings, legal registration details, affiliations or external profiles.
const WEBSITE_ID = SITE_URL + '/#website'
const ORGANIZATION_ID = SITE_URL + '/#organization'
const APPLICATION_ID = SITE_URL + '/#application'
const CREATOR_ID = SITE_URL + '/about#creator'
const PRODUCT_DESCRIPTION = 'Ratevo is a QR-based customer feedback and Google review drafting SaaS for local businesses, built by Aditya Singh under XOIEX.'

const ORGANIZATION = {
  '@type': 'Organization',
  '@id': ORGANIZATION_ID,
  name: 'Ratevo',
  alternateName: 'Ratevo by XOIEX',
  url: SITE_URL + '/',
  description: PRODUCT_DESCRIPTION,
}
const CREATOR = {
  '@type': 'Person',
  '@id': CREATOR_ID,
  name: 'Aditya Singh',
  url: CREATOR_ID,
}
const APPLICATION = {
  '@type': ['SoftwareApplication', 'WebApplication'],
  '@id': APPLICATION_ID,
  name: 'Ratevo',
  alternateName: 'Ratevo by XOIEX',
  url: SITE_URL + '/',
  applicationCategory: 'BusinessApplication',
  applicationSubCategory: 'Customer feedback and review drafting',
  operatingSystem: 'Web browser',
  description: PRODUCT_DESCRIPTION,
  image: SOCIAL_IMAGE,
  creator: { '@id': CREATOR_ID },
  publisher: { '@id': ORGANIZATION_ID },
  isPartOf: { '@id': WEBSITE_ID },
  featureList: ['Branded feedback QR cards', 'Customer-provided feedback', 'Editable AI-assisted review drafts', 'Business feedback activity dashboard'],
}
const HOME_STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'WebSite', '@id': WEBSITE_ID, name: 'Ratevo', alternateName: 'Ratevo by XOIEX', url: SITE_URL + '/', inLanguage: 'en', publisher: { '@id': ORGANIZATION_ID }, about: { '@id': APPLICATION_ID } },
    ORGANIZATION, CREATOR, APPLICATION,
  ],
}
const ABOUT_STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'AboutPage', '@id': SITE_URL + '/about#webpage', url: SITE_URL + '/about', name: PUBLIC_PAGES['/about'].title, description: PUBLIC_PAGES['/about'].description, isPartOf: { '@id': WEBSITE_ID }, mainEntity: { '@id': APPLICATION_ID }, about: [{ '@id': APPLICATION_ID }, { '@id': CREATOR_ID }] },
    ORGANIZATION, CREATOR, APPLICATION,
  ],
}

export function seoDescriptors(seo) {
  return [
    { name: 'description', content: seo.description },
    { name: 'robots', content: seo.indexable ? 'index, follow' : 'noindex, nofollow' },
    { property: 'og:type', content: 'website' },
    { property: 'og:site_name', content: 'Ratevo' },
    { property: 'og:title', content: seo.title },
    { property: 'og:description', content: seo.description },
    ...(seo.canonical ? [{ property: 'og:url', content: seo.canonical }] : []),
    ...(seo.image ? [{ property: 'og:image', content: seo.image }, { property:'og:image:width', content:'1200' }, { property:'og:image:height', content:'630' }, { property:'og:image:alt', content:'Ratevo by Xoiex – QR feedback and editable review drafts' }] : []),
    { name: 'twitter:card', content: seo.image ? 'summary_large_image' : 'summary' },
    { name: 'twitter:title', content: seo.title },
    { name: 'twitter:description', content: seo.description },
    ...(seo.image ? [{ name:'twitter:image', content:seo.image }, { name:'twitter:image:alt', content:'Ratevo by Xoiex – QR feedback and editable review drafts' }] : []),
  ]
}
