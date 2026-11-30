import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Two PWAs from one project: re:Translate (/) and the voice-only re:Voice (/voice/, see VOICE_DESIGN.md).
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
      },
    },
  },
});
