---
description: "Agent CLI catalog for Settings: lists Claude Code, Codex, Antigravity, GitHub Copilot, Grok Build, Factory Droid, and OpenCode in `ctx.agentAccounts` with their sign-in status and the bundles that turn them on, while their plugins are off."
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-cli-catalog

English | [中文](README.zh.md)

## Summary

Settings can list every agent CLI that official bundles run, Claude Code, Codex, Antigravity, GitHub Copilot, Grok Build, Factory Droid, and OpenCode, with its sign-in status and the bundles that turn it on, even while those bundles are off. When a plugin of the same product loads, its own entry takes the CLI's place. A check runs only the CLI's read-only status command, such as `codex login status` or `copilot --version`, when Settings reads the list. The plugin never signs a CLI in or out, nor reads a credential file.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The base bundle mounts the plugin, so Settings → Agent accounts lists the seven CLIs in every profile built on it.

### When to choose it

Keep it mounted wherever [`@deepseek-ai/dsh-agent-accounts`](../agent-accounts/README.md) runs, so a user can see which subscription CLIs are installed and signed in before turning on the bundle that uses one. A composition that should show only the CLIs of loaded plugins leaves the row out; Settings then lists only what providers register.

### Minimal configuration

The [base bundle](../../bundle/base/cordis.patch.yml) mounts the plugin after `agent-accounts` and the `subprocess` service, which it injects:

```yaml
- id: agent-cli-catalog
  name: '@deepseek-ai/dsh-agent-cli-catalog'
```

| Field | Default | Meaning |
|---|---|---|
| `statusGraceMs` | `3000` | Grace in milliseconds between the termination tiers of a status command's process range |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-agent-cli-catalog) is the exhaustive source for every accepted field. A value below 1 or above 2147483647 fails at load.

### What each CLI reports

Each CLI is registered as a candidate under the id `catalog:<cli>`, in the order of this table. Its entry carries `candidate: true` and `activations`: the bundle, the plugin row for an ACP CLI, the role (`route` or `subagent`), and whether the bundle loads on demand. Antigravity has no `route` use, because its terms forbid using it as a model for another app.

| CLI | Status command | Where the plugin looks for the CLI | Turned on by |
|---|---|---|---|
| Claude Code | `claude --setting-sources= auth status --json` | The native CLI of the Agent SDK installed beside `@deepseek-ai/dsh-llm-claude-code` | `dsh-llm-claude-code` (route), `dsh-subagent-claude-code` (subagent, on demand) |
| Codex | `codex login status` | `codex` in an absolute `PATH` folder; on Windows `codex.com` or `codex.exe`, else the native binary of the npm package beside `codex.cmd` | `dsh-llm-codex` (route, on demand), `dsh-subagent-codex` (on demand) |
| Antigravity | `agy login --status` | `agy` in an absolute `PATH` folder | `dsh-subagent-antigravity` |
| GitHub Copilot, Grok Build, Factory Droid, OpenCode | `<cli> --version` | The lookup of [`@deepseek-ai/dsh-subagent-acp-agents`](../subagent-acp-agents/README.md) with its default configuration | `dsh-llm-agent-cli`, row `llm-agent-cli-<cli>` (route); `dsh-subagent-acp-agents`, row `subagent-<cli>` (subagent) |

The table lists every agent CLI that an official bundle runs. Inclusion does not imply endorsement by, affiliation with, or support from their vendors.

A check uses dsh's own environment, without any plugin's configuration: Claude Code reads no user or project settings, as a request of the model route does, and the other CLIs see the credential-scrubbed parent environment. The ACP CLIs report `unverifiable`, because `--version` only shows that the CLI starts.

### When a plugin of the same product loads

A provider that registers a CLI of the same product, such as the Codex subagent provider or the Codex model route, hides the candidate. The provider's entry moves to the candidate's position and carries the candidate's `activations`; both Claude Code plugins share the Claude Code position. A hidden candidate runs no check while Settings lists, but `refresh('catalog:<cli>')` still runs it. Unloading the provider shows the candidate again; unloading this plugin withdraws every candidate. The model routes of `@deepseek-ai/dsh-llm-agent-cli` and `@deepseek-ai/dsh-llm-codex` register no entry, so a CLI whose route alone runs keeps its candidate.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin builds one `AgentCliCandidate` per CLI when it loads and registers each through `ctx.agentAccounts.registerCandidate` inside its own effect, so the registry owns the cache, the check scheduling, and the merge with real providers. The candidates reuse the providers' status commands and parsers from the shared entries of `@deepseek-ai/dsh-agent-accounts` (`./claude-code`, `./codex`, `./antigravity`) and the ACP account, catalog, and lookup from `@deepseek-ai/dsh-subagent-acp-agents`, so a candidate and its provider read the same output the same way. The lookup runs at each check, never at load, so installing a CLI shows up on the next check without a restart.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The plugin entry, its config, and the registration of every candidate |
| [`src/candidates.ts`](src/candidates.ts) | The seven candidates, their activations, and the lookup of the model route's Claude Code CLI |
| [`src/locate.ts`](src/locate.ts) | The search of the absolute `PATH` folders and the Windows lookup of Codex |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Agent accounts](../agent-accounts/README.md) — the Service that runs each status check and merges candidates with providers.
- [Agent accounts settings](../../client/ui-settings-agent-accounts/README.md) — the Settings page over the `agentAccounts` Remote.
- [Codex subagent](../subagent-codex/README.md), [Antigravity subagent](../subagent-antigravity/README.md), [ACP agent CLI subagents](../subagent-acp-agents/README.md), and the [Claude Code model route](../../llm/llm-claude-code/README.md) — the plugins whose entries replace the candidates.
- [Agent CLI model routes](../../llm/llm-agent-cli/README.md) — the read-only model routes that the `route` use of an ACP CLI turns on.
- [Subprocess](../../subprocess/subprocess/README.md) — the runtime that resolves each executable and runs each status command.

-----

<a id="model-experience"></a>
## Model Experience

None, as the candidates reach only the `agentAccounts` Remote that Settings reads and run nothing for a model.

#### KV Cache effect

None; the plugin adds nothing to a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- A candidate checks the CLI with dsh's own environment, so a plugin whose configuration sets a variable such as `CODEX_HOME` can report another status once it loads.
- Claude Code is found only through the model route's package: an installation without `@deepseek-ai/dsh-llm-claude-code` reports Claude Code as not installed, even with `claude` on `PATH`.
- Codex and Antigravity are searched only in absolute `PATH` folders; a relative entry is skipped. On Windows a Codex installed only as `codex.cmd` is checked through the native binary of its npm package, never through the script.
- Each read of the list can start one status process per visible CLI whose cached status is older than the Service's `statusTtlMs`.
- The ACP CLIs have no status command dsh may run, so their entries show only that the CLI starts.
- Only Claude Code and Antigravity declare where their usage limits come from. Claude Code's arrive with the model route's requests, so the candidate shows them as pending until the route has sent one. Antigravity runs `agy usage` only when the user asks for it in Settings while the CLI is signed in, and on Windows only as `agy.com` or `agy.exe`, while its status check also accepts `agy.cmd`. An Antigravity installed only as `agy.cmd` or `agy.bat` reports no limit and logs `AGENT_ACCOUNT_SCRIPT_ONLY`. Codex, GitHub Copilot, Grok Build, Factory Droid, and OpenCode report none that dsh reads: Grok Build shows the account's limit only with `/usage` inside a session.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Not verified against a live installation: the npm layout of the Windows Codex binary (`node_modules/@openai/codex/node_modules/@openai/codex-win32-<arch>/vendor/<target>/bin/codex.exe`), and whether a global pnpm installation resolves `@deepseek-ai/dsh-llm-claude-code` from this package.

</details>
