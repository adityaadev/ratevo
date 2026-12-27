import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { PUBLIC_PAGES, getSeo, seoDescriptors, SITE_URL } from '../src/seo/metadata.mjs'

const escape = (value) => String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;')
const head = (seo) => [
  `<title>${escape(seo.title)}</title>`,
  ...seoDescriptors(seo).map((descriptor) => `<meta data-ratevo-seo ${Object.entries(descriptor).map(([name, value]) => `${name}="${escape(value)}"`).join(' ')} />`),
  ...(seo.canonical ? [`<link data-ratevo-seo rel="canonical" href="${escape(seo.canonical)}" />`] : []),
  ...(seo.structuredData ? [`<script data-ratevo-seo type="application/ld+json">${JSON.stringify(seo.structuredData).replace(/</g,'\\u003c')}</script>`] : []),
].join('\n    ')

export function seoPrerender() {
  let config
  return {
    name: 'ratevo-seo-prerender',
    apply: 'build',
    configResolved(resolved) { config = resolved },
    async closeBundle() {
      if (config.build.ssr) return
      const out = path.resolve(config.root, config.build.outDir)
      const original = await readFile(path.join(out,'index.html'),'utf8')
      const marker = /<!-- SEO:START -->[\s\S]*?<!-- SEO:END -->/
      if (!marker.test(original) || !original.includes('<div id="root"></div>')) throw new Error('Ratevo SEO template markers missing')
      const makePage = (seo, content = '') => original.replace(marker, `<!-- SEO:START -->\n    ${head(seo)}\n    <!-- SEO:END -->`).replace('<div id="root"></div>', `<div id="root">${content}</div>`)
      const server = await createServer({ root: config.root, configFile: false, mode: config.mode, plugins: [react()], ssr: { noExternal: ['react-router-dom', 'react-router'], resolve: { conditions: ['module', 'module-sync', 'import', 'production'] } }, server: { middlewareMode: true, watch: null, hmr: false }, appType: 'custom' })
      try {
        const { renderPublicPage } = await server.ssrLoadModule('/src/seo/prerender.jsx')
        for (const route of Object.keys(PUBLIC_PAGES)) {
          const content = renderPublicPage(route)
          if (!content.includes('<h1')) throw new Error(`Missing rendered heading on ${route}`)
          await writeFile(path.join(out, route === '/' ? 'index.html' : `${route.slice(1)}.html`), makePage(getSeo(route), content))
          console.log(`SEO prerendered ${route}`)
        }
        // This shell is intentionally non-indexable; public pages get distinct static HTML.
        await writeFile(path.join(out,'app.html'), makePage({ ...getSeo('/not-found'), title: 'Ratevo | Account & Feedback' }))
        await writeFile(path.join(out,'404.html'), makePage(getSeo('/not-found'), '<main style="padding:2rem"><h1>Page not found</h1><p><a href="/">Return to Ratevo</a></p></main>'))
        const sitemap = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + Object.keys(PUBLIC_PAGES).map(route => `  <url><loc>${SITE_URL}${route}</loc></url>`).join('\n') + '\n</urlset>\n'
        await writeFile(path.join(out,'sitemap.xml'),sitemap)
      } finally { await server.close() }
    },
  }
}
