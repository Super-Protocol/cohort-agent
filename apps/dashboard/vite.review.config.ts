import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/**
 * Builds `review/index.html` into ONE self-contained file (JS, CSS and the two
 * variable fonts inlined), because the review host hands out a signed URL per
 * object and relative asset requests from a multi-file build would arrive without
 * one. Not part of the application: `apps/dashboard` ships as a Next.js app.
 */
export default defineConfig({
  root: fileURLToPath(new URL('./review', import.meta.url)),
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      'sb-original/image-context': fileURLToPath(new URL('./review/stubs/image-context.ts', import.meta.url)),
    },
  },
  plugins: [react(), tailwindcss(), viteSingleFile()],
  build: {
    outDir: fileURLToPath(new URL('./review-static', import.meta.url)),
    emptyOutDir: true,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 20_000,
  },
});
