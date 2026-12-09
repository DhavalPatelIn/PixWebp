import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // '/' works on Vercel; use './' only if hosting from a subfolder
  base: '/',
  server: {
    port: 5173,
    strictPort: false,
    open: true,
  },
})
