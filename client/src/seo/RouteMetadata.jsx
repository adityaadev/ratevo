import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { getSeo, seoDescriptors } from './metadata.mjs'

export default function RouteMetadata() {
  const { pathname } = useLocation()
  useEffect(() => {
    const seo = getSeo(pathname)
    document.title = seo.title
    document.head.querySelectorAll('[data-ratevo-seo]').forEach((node) => node.remove())
    for (const descriptor of seoDescriptors(seo)) {
      const node = document.createElement('meta')
      for (const [key,value] of Object.entries(descriptor)) node.setAttribute(key, value)
      node.setAttribute('data-ratevo-seo', '')
      document.head.appendChild(node)
    }
    if (seo.canonical) {
      const link = document.createElement('link')
      link.rel = 'canonical'
      link.href = seo.canonical
      link.setAttribute('data-ratevo-seo', '')
      document.head.appendChild(link)
    }
    if (seo.structuredData) {
      const script = document.createElement('script')
      script.type = 'application/ld+json'
      script.setAttribute('data-ratevo-seo', '')
      script.textContent = JSON.stringify(seo.structuredData)
      document.head.appendChild(script)
    }
  }, [pathname])
  return null
}
