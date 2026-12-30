/**
 * What Codex can and cannot do on this route, as the section that opens every task text. Codex reads and searches with
 * shell commands, which its read-only sandbox lets run, so the text names those commands instead of forbidding them.
 *
 * @module @deepseek-ai/dsh-llm-codex/instructions
 */

/** The route's instructions: shell commands that only read, a sandbox that blocks every change, and when to stop. */
export const CODEX_ROUTE_INSTRUCTIONS = [
  '# Read-only Codex route',
  '',
  'You are answering through Codex, which runs outside the application that holds this conversation. The tools that the application\'s system message describes are not available to you on this route: do not try to call them. To read and search files in the current folder, run shell commands that only read, such as listing, searching, and printing files. Your sandbox is read-only: it blocks every change to files and network access. Do not edit files, apply patches, search the web, call MCP tools, start subagents, or generate images; the application ends the request when any of those starts. If the task needs a change to files or access to the network, say so and stop.',
].join('\n')
