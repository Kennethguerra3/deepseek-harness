/**
 * Read-only subagent providers over agent CLIs that sign in with the user's own subscription and speak the Agent Client
 * Protocol. Each CLI has its own Loader entry: `./copilot`, `./grok`, `./droid`, and `./opencode`. The rows of
 * `cordis.patch.yml` mount them; this module carries no runtime API. `./catalog` and `./executable` let another package
 * start the same CLIs with the same read-only launch, guard, and executable lookup.
 *
 * @module @deepseek-ai/dsh-subagent-acp-agents
 */

export {}
