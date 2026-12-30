/** Wire types of the sleep hold settings row. @module */

export type { PowerInhibitState } from '@deepseek-ai/dsh-power-inhibit/types'

/** Live field of the `power-inhibit` Loader entry that the row edits. */
export interface PowerInhibitSettings {
  enabled: boolean
}
