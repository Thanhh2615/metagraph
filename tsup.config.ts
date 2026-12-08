import { rmSync } from 'node:fs';
import { defineConfig, type Options } from 'tsup';

function createSubpathConfig(entry: Record<string, string>): Options {
  return {
    entry,
    format: ['esm', 'cjs'],
    dts: true,
    clean: false,
    target: 'node20',
    sourcemap: false,
    treeshake: true,
    splitting: false,
    external: ['ws', 'libsignal', 'fluent-ffmpeg', 'ffmpeg-static'],
    outExtension({ format }) {
      return { js: format === 'cjs' ? '.cjs' : '.js' };
    },
  };
}

export default defineConfig(() => {
  rmSync('dist', { recursive: true, force: true });
  return [
    createSubpathConfig({ index: 'src/index.ts' }),
    createSubpathConfig({ 'mobile/index': 'src/mobile/index.ts' }),
    createSubpathConfig({ 'e2ee/index': 'src/e2ee/index.ts' }),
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
  ];
});
