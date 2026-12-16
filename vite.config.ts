import { defineConfig } from 'vitest/config'
import { loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { buildHeadersFile } from './build/securityHeaders'

/** Writes dist/_headers (CSP and other security headers, SEC-09) on production builds. */
function securityHeaders(mode: string): Plugin {
  return {
    name: 'nexali-security-headers',
    apply: 'build',
    generateBundle() {
      const env = loadEnv(mode, process.cwd(), 'VITE_')
      this.emitFile({ type: 'asset', fileName: '_headers', source: buildHeadersFile(env.VITE_SUPABASE_URL) })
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
