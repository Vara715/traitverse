import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { normalizeHostingBasePath } from './src/offline/basePath'

const base = normalizeHostingBasePath(process.env['VITE_BASE_PATH'])

export default defineConfig({
  base,
  plugins: [react(), tailwind()],
  worker: {
    format: 'es',
  },
})
