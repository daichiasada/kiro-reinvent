import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Three bundles from one project: re:Translate (/, which also serves the read-only app share at /#/shared/<uuid>, see READONLY_APP_SHARE.md),
// the voice-only re:Voice (/voice/, see VOICE_DESIGN.md), and a TEMPORARY photo orientation tool re:Orient (/orient/, see PHOTO_ORIENT_TOOL.md).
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
        orient: resolve(import.meta.dirname, 'orient/index.html'),
      },
    },
  },
});
