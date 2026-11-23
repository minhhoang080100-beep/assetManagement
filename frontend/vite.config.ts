import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  if (command === 'build' && mode === 'production') {
    const apiUrl = String(env.VITE_API_URL || '').trim()
    if (!apiUrl) {
      throw new Error('Build production bị dừng: thiếu VITE_API_URL của backend.')
    }
    let parsed: URL
    try {
      parsed = new URL(apiUrl)
    } catch {
      throw new Error('Build production bị dừng: VITE_API_URL không phải URL hợp lệ.')
    }
    const isLoopback = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)
    if (parsed.protocol !== 'https:' && !isLoopback) {
      throw new Error('Build production bị dừng: VITE_API_URL public phải dùng HTTPS.')
    }
  }

  return {
    plugins: [react()],
    build: {
      // Never package stale chunks from a previous local release.
      emptyOutDir: true,
    },
  }
})
