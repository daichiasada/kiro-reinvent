import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Four bundles from one project (the fourth is the ReadOnly viewer of synced shares at /ref/, see SHARE_SYNC_DESIGN.md): re:Translate (/), the voice-only re:Voice (/voice/, see VOICE_DESIGN.md), and
// the unauthenticated 共有リンク viewer (/share/, see REFERENCE_MODE.md). A fifth, TEMPORARY entry is the photo orientation tool re:Orient (/orient/, see PHOTO_ORIENT_TOOL.md).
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
        ref: resolve(import.meta.dirname, 'ref/index.html'),
        orient: resolve(import.meta.dirname, 'orient/index.html'),
      },
    },
  },
});
