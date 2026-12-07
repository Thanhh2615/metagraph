import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: {
      index: 'src/index.ts',
      'mobile/index': 'src/mobile/index.ts',
      'e2ee/index': 'src/e2ee/index.ts',
    },
    format: ['esm', 'cjs'],
    dts: true,
    clean: true,
    target: 'node20',
    sourcemap: true,
    splitting: false,
    external: ['ws', 'libsignal', 'fluent-ffmpeg', 'ffmpeg-static'],
    outExtension({ format }) {
      return { js: format === 'cjs' ? '.cjs' : '.js' };
    },
  },
  {
    entry: { 'cli/index': 'src/cli/index.ts' },
    format: ['esm'],
    dts: false,
    clean: false,
    target: 'node20',
    sourcemap: false,
    banner: { js: '#!/usr/bin/env node' },
    outExtension() {
      return { js: '.js' };
    },
  },
]);
