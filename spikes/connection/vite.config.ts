/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// BASE_PATH lets the same build run locally ("./") and under /PopcornSync/spikes/connection/ on Pages.
const base = process.env.BASE_PATH ?? './';

export default defineConfig({
  base,
  plugins: [react()],
  build: { outDir: 'dist', target: 'es2022' },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
