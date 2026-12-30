/**
 * Read-only model routes over agent CLIs that sign in with the user's own subscription: GitHub Copilot, Grok Build,
 * Factory Droid, and OpenCode. Each CLI has its own Loader entry: `./copilot`, `./grok`, `./droid`, and `./opencode`;
 * the rows of `cordis.patch.yml` mount them. This module is not a Loader entry: it exports the contract a further CLI's
 * driver implements, the task text that opens with the route's own instructions, the Session folder lookup that a
 * further route, such as Codex's, passes to its adapter, and the registration of a route's CLI with `ctx.agentAccounts`.
 *
 * @module @deepseek-ai/dsh-llm-agent-cli
 */

export {
  agentCliFailure, type AgentCliDriver, type AgentCliEvent, type AgentCliFailureCode, type AgentCliRequest,
} from './driver.ts'
export { AgentCliAdapter, DEFAULT_MODEL, type AgentCliRoute, type SessionFolders } from './adapter.ts'
export { ACP_ROUTE_INSTRUCTIONS, CONVERSATION_FORMAT, renderPrompt } from './prompt.ts'
export { ContextSessionFolders } from './folders.ts'
export { registerRouteAccount } from './account.ts'
