/** Browser entry of the sleep hold settings row and its Remote. */

import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-client-ui-settings-power/remote'
import { mountPowerUi } from './mount.ts'

export { inject } from './mount.ts'
export type { PowerRowInjected, PowerRowProps, PowerWrite } from './PowerRow.tsx'

/**
 * Mount the sleep hold Remote and its settings row.
 * @param ctx - browser plugin context.
 * @returns the disposer that withdraws the row, then the Remote.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountPowerUi(ctx, remote)
}
