/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { localMovie } from './scripts/local-movie-plugin.mjs';

// BASE_PATH lets the same build run locally ("./") and under /PopcornSync/app/ on Pages.
const base = process.env.BASE_PATH ?? './';

export default defineConfig({
  base,
  plugins: [react(), localMovie()],
  // @ffmpeg/ffmpeg starts its own module worker via new URL(..., import.meta.url); pre-bundling breaks that.
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg'] },
  worker: { format: 'es' },
  build: { outDir: 'dist', target: 'es2022', rolldownOptions: { input: ['index.html', 'privacy.html'] } },
  test: { environment: 'node', include: ['src/**/*.test.ts'], setupFiles: ['src/test/setup.ts'], testTimeout: 60000 },
});
