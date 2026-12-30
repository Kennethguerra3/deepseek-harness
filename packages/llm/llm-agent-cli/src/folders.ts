/**
 * The Session folder lookup that every route passes to its adapter. It imports neither a CLI driver nor the ACP
 * catalog, so a route over another CLI, such as Codex's, reuses it without loading the ACP routes.
 *
 * @module @deepseek-ai/dsh-llm-agent-cli/folders
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-working-directory'
import { assertUsableCwd } from '@deepseek-ai/dsh-subagent'
import type { SessionFolders } from './adapter.ts'
import { agentCliFailure } from './driver.ts'

/**
 * The folder of a request's Session, from the live Agent and the working-directory service, without reading the
 * Session's events. One synchronous file-system check confirms that the folder is an absolute, enterable directory.
 */
export class ContextSessionFolders implements SessionFolders {
  /**
   * @param ctx - context carrying the Agent registry and the working directories.
   * @param displayName - provider name that failures use.
   * @param plugin - plugin name that opens the cause of a failed folder check, which reaches the Host log.
   */
  constructor(private readonly ctx: Context, private readonly displayName: string, private readonly plugin: string) {}

  /**
   * @param sessionId - the Session the request names; undefined for a request outside a Session.
   * @returns the Session's local folder.
   * @throws {LlmError} `AGENT_CLI_NO_WORKSPACE` without an open Session, for a Session on an execution host, and for
   *   a folder that does not exist.
   */
  folder(sessionId: GenerateOptions['sessionId']): string {
    const agent = sessionId === undefined ? undefined : this.ctx.agents.get(sessionId)
    if (agent === undefined) {
      throw agentCliFailure(
        `${this.displayName} answers only the conversation of an open Session, in that Session's folder.`,
        'AGENT_CLI_NO_WORKSPACE',
      )
    }
    if (this.ctx.workingDirectory.host(agent.session) !== undefined) {
      throw agentCliFailure(
        `${this.displayName} runs on this computer only, and this Session works on an execution host. `
        + 'Choose another model for this Session.',
        'AGENT_CLI_NO_WORKSPACE',
      )
    }
    const cwd = this.ctx.workingDirectory.get(agent.session)
    try {
      return assertUsableCwd(this.plugin, 'Session folder', cwd)
    } catch (error: unknown) {
      throw agentCliFailure(`The folder of this Session is not available, so ${this.displayName} cannot run there.`, 'AGENT_CLI_NO_WORKSPACE', error)
    }
  }
}
