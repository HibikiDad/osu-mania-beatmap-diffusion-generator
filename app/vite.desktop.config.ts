import { defineConfig } from 'vite'

/** 電腦版介面，由 model/gui/server.py 提供。和手機版分開輸出，不會進 APK。 */
export default defineConfig({
  base: './',
  publicDir: false,
  build: { outDir: '../model/gui/web', emptyOutDir: true, rolldownOptions: { input: 'desktop.html' } },
})
