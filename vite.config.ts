import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  worker: { format: 'es' },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: { groups: [{ name: 'chart-renderer', test: /[\\/]node_modules[\\/]zrender[\\/]/ }] },
      },
    },
  },
})
