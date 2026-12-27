import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { seoPrerender } from './scripts/seo-prerender.mjs'

export default defineConfig({
  plugins: [react(), seoPrerender()],
  server: {
    port: 5174,
    proxy: {
      '/api': {
        target: 'http://localhost:4001',
        changeOrigin: true
      }
    }
  }
})