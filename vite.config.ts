/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [svelte(), tailwindcss()],
  // Evita que o Vite recarregue o rascunho ao descobrir o worker pela primeira vez.
  optimizeDeps: { include: ['@zip.js/zip.js', 'saxes'] },
  test: {
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
  },
})
