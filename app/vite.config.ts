/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { localMovie } from './scripts/local-movie-plugin.mjs';
import { notices } from './scripts/notices.mjs';
import live from './vercel.json' with { type: 'json' };

// BASE_PATH lets the same build run locally ("./") and under /PopcornSync/app/ on Pages.
const base = process.env.BASE_PATH ?? './';

// The preview server sends what Vercel sends, so every check runs under the live site's security headers.
const headers = Object.fromEntries(live.headers.find((h) => h.source === '/(.*)')!.headers.map((h) => [h.key, h.value]));

export default defineConfig({
  base,
  plugins: [react(), localMovie(), notices()],
  // @ffmpeg/ffmpeg starts its own module worker via new URL(..., import.meta.url); pre-bundling breaks that.
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg'] },
  worker: { format: 'es' },
  preview: { headers },
  build: { outDir: 'dist', target: 'es2022', rolldownOptions: { input: ['index.html', 'privacy.html', 'credits.html'] } },
  test: { environment: 'node', include: ['src/**/*.test.ts'], setupFiles: ['src/test/setup.ts'], testTimeout: 60000 },
});
