import { defineConfig } from 'tsdown'

/**
 * Bundle the plugin, the run client, and the account check separately so none depends on an unpublished chunk. The
 * Codex model route of `@deepseek-ai/dsh-llm-codex` imports the last two.
 */
export default defineConfig(['index', 'run', 'account'].map(name => ({
  entry: [`lib/types/${name}.js`],
  outDir: 'lib',
  format: 'esm' as const,
  platform: 'node' as const,
  target: 'es2024' as const,
  fixedExtension: false,
  dts: false,
  clean: false,
})))
