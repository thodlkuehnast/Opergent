import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        // The process of voice input is a script of its own next to the app.
        input: { index: resolve('src/main/index.ts'), 'voice-worker': resolve('src/main/voice/worker.ts') }
      }
    }
  },
  preload: {},
  renderer: {
    plugins: [react()]
  }
})
