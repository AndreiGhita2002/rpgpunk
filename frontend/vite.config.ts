import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The Flask backend (uv run rpgpunk serve) listens on 5050. In dev, Vite proxies the API and
// the Socket.IO websocket so everything is same-origin (session cookie just works).
const BACKEND = process.env.RPGPUNK_BACKEND ?? 'http://127.0.0.1:5050'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': BACKEND,
      '/socket.io': { target: BACKEND, ws: true },
    },
  },
})
