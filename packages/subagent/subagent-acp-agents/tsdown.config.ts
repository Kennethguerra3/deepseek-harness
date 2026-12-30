import { defineConfig } from 'tsdown'

/** Build self-contained Loader entries, so that the package needs no private chunks. */
export default defineConfig(['index', 'copilot', 'droid', 'grok', 'opencode'].map(name => ({
  entry: [`lib/types/${name}.js`],
  outDir: 'lib',
  format: 'esm' as const,
  platform: 'node' as const,
  target: 'es2024' as const,
  fixedExtension: false,
  dts: false,
  clean: false,
})))
