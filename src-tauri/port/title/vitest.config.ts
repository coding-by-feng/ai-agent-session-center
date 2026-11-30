import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

// The mirror runs the original test file against the copied original (scripts/liteplus-port-mirror.mjs).
export default defineConfig({ resolve: { alias: { '@': resolve(import.meta.dirname, 'src') } }, test: { include: ['test/**/*.test.ts'] } });
