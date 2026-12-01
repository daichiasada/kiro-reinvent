import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Three bundles from one project: re:Translate (/), the voice-only re:Voice (/voice/, see VOICE_DESIGN.md), and
// the unauthenticated 共有リンク viewer (/share/, see SHARE_DESIGN.md).
export default defineConfig({
  plugins: [react()],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        voice: resolve(import.meta.dirname, 'voice/index.html'),
        share: resolve(import.meta.dirname, 'share/index.html'),
      },
    },
  },
});
