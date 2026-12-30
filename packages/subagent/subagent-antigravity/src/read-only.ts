/**
 * What makes a run read-only: the settings that make the CLI deny every change, and the check of the tool steps it
 * reports, which ends a run that uses a tool those settings do not cover.
 *
 * The CLI's rules name kinds of access, not tools, and have no form for "nothing else": tools without a kind, such as
 * image generation, scheduling, and subagents, run without a rule to stop them. The check therefore lists the tools a
 * read-only run may use and refuses every other one, including tools a later CLI version adds.
 *
 * @module @deepseek-ai/dsh-subagent-antigravity/read-only
 */

import { z } from 'zod'

/**
 * Settings of a read-only run, passed for that session only. The CLI starts headless runs in its `auto` mode when no
 * mode is set, which edits files and runs commands without asking and is not visible in the permission mode it reports;
 * an empty `agentMode` turns that off. Its deny rules win over every mode, setting, and allow rule. Reading a web page is
 * denied because its address can carry workspace content away. Both command rules are needed: the CLI documents `unsandboxed`
 * for business accounts only, but version 1.6.5 checks a personal account's commands against it too.
 */
export const READ_ONLY_SETTINGS = JSON.stringify({
  agentMode: '',
  allowNonWorkspaceAccess: false,
  permissions: {
    deny: ['write_file(*)', 'command(*)', 'unsandboxed(*)', 'mcp(*)', 'execute_url(*)', 'read_url(*)'],
  },
})

/** Tools that only read workspace files, under their current and earlier names, and tools that only end or ask. */
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'read_file', 'view_file', 'list_dir', 'list_directory', 'grep_search', 'search_directory', 'find_by_name', 'find_file',
  'finish', 'ask_question', 'ask_permission', 'list_permissions',
])

/**
 * Tools the CLI checks against a rule in {@link READ_ONLY_SETTINGS}, so an attempt is denied. Tools that send content
 * out of the workspace are left out although a rule covers them: their start already ends the run, because a denial
 * that failed would be seen only after the content had left.
 */
const DENIED_TOOLS: ReadonlySet<string> = new Set([
  'write_file', 'create_file', 'write_to_file', 'edit_file', 'replace_file_content', 'run_command',
])

/** States of a denied tool's step: it is reported as active before the CLI checks its rules, and as failed after. */
const DENIED_STATES: ReadonlySet<string | undefined> = new Set(['ACTIVE', 'ERROR'])

/** The fields of a `step_update` payload that identify a tool call. */
export const toolStep = z.object({
  step_type: z.string(),
  state: z.string().optional(),
  tool_name: z.string().optional(),
  tool_info: z.object({ name: z.string().optional() }).optional(),
  subagent_info: z.unknown().optional(),
})

/**
 * Find the tool use that a read-only run must not make.
 * @param step - one reported step.
 * @returns what was used, for the Host log; undefined when the step uses no tool, a read-only one, or one the CLI is
 *   about to deny or has denied.
 */
export function forbiddenToolUse(step: z.infer<typeof toolStep>): string | undefined {
  if (step.subagent_info !== undefined) return 'a subagent'
  const names = [step.tool_name, step.tool_info?.name].filter(name => name !== undefined)
  if (names.length === 0) return step.step_type === 'tool' ? 'an unnamed tool' : undefined
  return names.find(name => !READ_ONLY_TOOLS.has(name) && !(DENIED_TOOLS.has(name) && DENIED_STATES.has(step.state)))
}
