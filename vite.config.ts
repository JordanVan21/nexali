import { defineConfig } from 'vitest/config'
import { loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { buildHeadersFile, metaContentSecurityPolicy, supabaseOrigin } from './build/securityHeaders'

/** Writes dist/_headers and a CSP meta tag (SEC-09) on production builds only (dev keeps HMR working). */
function securityHeaders(mode: string): Plugin {
  return {
    name: 'nexali-security-headers',
    apply: 'build',
    generateBundle() {
      const env = loadEnv(mode, process.cwd(), 'VITE_')
      this.emitFile({ type: 'asset', fileName: '_headers', source: buildHeadersFile(env.VITE_SUPABASE_URL) })
    },
    // The same CSP as a meta tag: the only CSP the native app gets.
    transformIndexHtml() {
      const env = loadEnv(mode, process.cwd(), 'VITE_')
      const content = metaContentSecurityPolicy(supabaseOrigin(env.VITE_SUPABASE_URL))
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content }, injectTo: 'head-prepend' }]
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react(), securityHeaders(mode)],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      exclude: [
        'src/main.tsx',
        'src/vite-env.d.ts',
        'src/types/**',
        'supabase/**',
        'dist/**',
      ],
    },
  },
}))
