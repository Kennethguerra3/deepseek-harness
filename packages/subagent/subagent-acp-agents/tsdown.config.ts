import { defineConfig } from 'tsdown'

/**
 * Build self-contained Loader entries, and the catalog, executable lookup, and account check that the model routes of
 * `@deepseek-ai/dsh-llm-agent-cli` import, so that the package needs no private chunks.
 */
export default defineConfig(['index', 'copilot', 'droid', 'grok', 'opencode', 'catalog', 'executable', 'account'].map(name => ({
  entry: [`lib/types/${name}.js`],
  outDir: 'lib',
  format: 'esm' as const,
  platform: 'node' as const,
  target: 'es2024' as const,
  fixedExtension: false,
  dts: false,
  clean: false,
})))
