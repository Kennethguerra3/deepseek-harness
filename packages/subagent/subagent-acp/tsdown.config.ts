import { defineConfig } from 'tsdown'

/** Bundle the plugin and the run client separately so neither depends on an unpublished chunk. */
export default defineConfig(['index', 'run'].map(name => ({
  entry: [`lib/types/${name}.js`],
  outDir: 'lib',
  format: 'esm' as const,
  platform: 'node' as const,
  target: 'es2024' as const,
  fixedExtension: false,
  dts: false,
  clean: false,
})))
