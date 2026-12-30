---
description: "Read-only subagents backed by the agent CLIs of the user's own subscriptions (GitHub Copilot, Grok Build, Factory Droid, OpenCode), for users who turn them on and maintainers of their catalog, limits, and failure reports."
kind: "package-bundle"
---

# @deepseek-ai/dsh-subagent-acp-agents

English | [中文](README.zh.md)

## Summary

Enable `@deepseek-ai/dsh-subagent-acp-agents` to delegate read-only tasks to GitHub Copilot, Grok Build, Factory Droid, or OpenCode, installed and signed in with your own plan on the computer where dsh runs. Each delegation starts the CLI in the parent Session's workspace, sends one task over the Agent Client Protocol, and returns the answer or a safe failure diagnostic. Every CLI has its own plugin row, switched off. dsh never reads a CLI's credentials and never signs one in. These are subagents, not model routes: their models do not appear in the model picker.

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

Install a CLI, sign in once in a terminal, enable **ACP agent CLI subagents** on the Web or Desktop Plugins page, then turn on the row of that CLI. **Settings → Agent accounts** shows its state.

| CLI | Row | Tool | Sign in | Checked version |
|---|---|---|---|---|
| GitHub Copilot | `subagent-copilot` | `subagent_copilot` | `copilot login` | 1.0.129 |
| Grok Build | `subagent-grok` | `subagent_grok` | `grok login` | 1.0.122 |
| Factory Droid | `subagent-droid` | `subagent_droid` | `droid` | documentation only |
| OpenCode | `subagent-opencode` | `subagent_opencode` | `opencode auth login` | 1.19.4 |

The table lists agent CLIs that speak the Agent Client Protocol, sign in with the user's own plan, and can be started read-only. **Checked version** names the version whose launch options were checked; Factory Droid was checked against its documentation only. Inclusion does not imply endorsement by, affiliation with, or support from their vendors.

### Installing the Bundle

The bundle ships with dsh and is listed on the Plugins page under **Experimental**, after expanding the list. Its layer inserts one provider row and one global tool row per CLI. The provider rows are disabled, and a tool appears only while its provider is registered, so enabling the bundle alone gives the model nothing. A CLI starts only on delegation. The layer inserts Host rows only, so any profile can select it.

### Configuration

Each CLI is its own Loader entry: `@deepseek-ai/dsh-subagent-acp-agents/copilot`, `/grok`, `/droid`, and `/opencode`. The entry fixes the command line, which no field can extend. All entries accept the same fields.

| Field | Default | Meaning |
|---|---|---|
| `providerName` | `copilot`, `grok`, `droid`, or `opencode` | Registry name on `ctx.subagents`; each mounted instance needs its own, and `llm-claude-code` is reserved |
| `executable` | the CLI's usual name | The CLI: an absolute path, or a name looked up for each run in the absolute folders of `PATH`; on Windows an `.exe` or `.com` file |
| `model` | the CLI's setting | Model id, for OpenCode as `provider/model`; a value that starts like an option is rejected, and `/droid` rejects any value |
| `env` | `{}` | Explicit child environment over the credential-scrubbed parent environment; a variable that the package sets itself, or that widens what the CLI may do, is rejected |
| `disposeEofGraceMs` | `6000` | Time for the CLI to finish on its own after its input closes |
| `disposeGraceMs` | `3000` | Grace between the termination tiers of a CLI process |
| `maxMessageBytes` | `8388608` | Longest protocol message accepted from the CLI, in bytes |
| `maxOutputLength` | `1048576` | Most answer text and tool-call ids kept for one run, in UTF-16 code units |

### Permissions

Every run is read-only, and no field adds an argument, a tool, or a permission. Whoever writes the configuration still decides what runs: `executable` can name another program, and `env` accepts every other variable. Three layers hold the limit for the CLIs in the table:

1. The command line offers the CLI's agent only its tools for reading and searching files, as the [catalog](#command-lines) shows.
2. dsh offers the CLI no file or terminal access of its own and answers every permission request with a refusal.
3. dsh reads each tool call the CLI reports. A call of any kind other than `read` or `search` that starts running ends the process and fails the run with `forbidden-tool`. A tool call that dsh cannot read, or with a status or kind that ACP does not define, ends the run as well. A call the CLI itself refused does not.

A run inherits dsh's environment, so a variable there can widen what a CLI may do. Copilot 1.0.80 reads `COPILOT_ALLOW_ALL` as `--allow-all-tools` whatever its value, even `false`, and `COPILOT_ASSISTED_APPROVAL` lets a model judge answer permission requests. `OPENCODE_CONFIG` and `OPENCODE_CONFIG_DIR` add configuration that can define agents, plugins, and tools outside the rules below, and `OPENCODE_TEST_MANAGED_CONFIG_DIR` moves the managed folder, which OpenCode merges after those rules. dsh starts no run while such a variable is set, whatever its value, and leaves it as it is. The plugin's `env` cannot set them either.

The third layer detects; it does not prevent. A tool is reported as it starts, so it can have acted before the process ends.

dsh does not control what else the CLI does. The CLI runs outside dsh's sandbox with your account's permissions, and it reads its own configuration. Hooks, plugins, and MCP servers configured there or in the workspace can still start, and their commands are not tool calls that dsh sees. Two CLIs narrow this. OpenCode runs with `--pure`, which leaves external plugins out, and without the workspace's own configuration: its `opencode.json`, its `.opencode` folder, and its `AGENTS.md` and `CLAUDE.md` are not read. Grok keeps its folder trust on, so an unknown workspace's hooks, plugins, and MCP servers do not start. Copilot starts the workspace's hooks, plugins, and MCP servers once you have trusted that folder in Copilot, and it always takes the workspace's `AGENTS.md` as instructions: it ignores `--no-custom-instructions` over ACP. Review that configuration before delegating in a workspace you do not trust. A CLI can also read files outside the workspace, and what it reads goes to its vendor. OpenCode cannot, and its `read` tool refuses `.env` files, unless its managed or organization configuration allows it (see the limits below); its `grep` can still show the lines of `.env` files. dsh's own permission mode does not reach the child.

### What you get

The parent Agent receives the child's name when the task is accepted and a completion notice with the answer, or with the stop reason and diagnostic. Cancelling a run ends the CLI process.

### Failure and recovery

A CLI that cannot be found fails with `ACP_AGENT_NOT_INSTALLED` before anything starts; `ACP_AGENT_LOOKUP_FAILED` means the lookup itself failed. `ACP_AGENT_NOT_EXECUTABLE` means that `executable` names a script on Windows; name the `.exe` file. `ACP_AGENT_UNSAFE_ENVIRONMENT` names a variable that widens what the CLI may do; remove it from the environment and restart dsh. Any other diagnostic names the product, stage, and category. The Host log records the same facts and the error code. What the CLI itself said is not recorded, and its stderr is dropped, because either can quote the task or your account.

| Category | Meaning and next step |
|---|---|
| `authentication` | The CLI has no sign-in; run the command that the message names in a terminal |
| `forbidden-tool` | The CLI used a tool that does more than read, whose kind the message names; narrow the task |
| `session-config` | OpenCode did not accept dsh's read-only agent, so no task was sent; check which version is installed |
| `protocol` | The CLI sent a session update that dsh cannot read; check which version is installed |
| `output-limit` | A message or the answer exceeded `maxMessageBytes` or `maxOutputLength` |

The [ACP provider](../subagent-acp/README.md#failure-and-recovery) describes the remaining categories.

### Agent accounts

While [`ctx.agentAccounts`](../agent-accounts/README.md) is loaded, each enabled provider registers its CLI there. None has a command that reports a sign-in and that dsh may run, so dsh runs `<cli> --version` and Settings shows **Installed, sign-in can't be checked** when the CLI answers. A CLI that is not found shows **Not installed**.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The catalog is closed: a row selects an entry, and configuration cannot add arguments. A CLI's plan pays for that CLI's own agent; the provider therefore hands over a whole task and leaves the agent loop, prompt, and tools to the CLI. Do not turn this package into a model route, and do not read a CLI's stored token to call its service directly.

### Source map

| File | Role |
|---|---|
| [`src/copilot.ts`](src/copilot.ts), [`src/grok.ts`](src/grok.ts), [`src/droid.ts`](src/droid.ts), [`src/opencode.ts`](src/opencode.ts) | One Loader entry per CLI |
| [`src/provider.ts`](src/provider.ts) | Configuration, provider and account registration shared by the entries |
| [`src/index.ts`](src/index.ts) | Package root; carries no runtime API |
| [`src/catalog.ts`](src/catalog.ts) | The four CLIs: command line, environment, sign-in and status commands |
| [`src/executable.ts`](src/executable.ts) | CLI lookup, including the executable behind an npm script on Windows |
| [`src/account.ts`](src/account.ts) | Installation state for Settings |
| [`src/failure.ts`](src/failure.ts) | Error class and codes before a CLI starts |
| [`grok-read-only.md`](grok-read-only.md) | The Grok agent profile that lists its two tools |
| [`cordis.patch.yml`](cordis.patch.yml) | The layer that registers the providers and their delegation tools |

The protocol client, its guard, and its diagnostics are [`@deepseek-ai/dsh-subagent-acp/run`](../subagent-acp/README.md#start-a-guarded-run).

The `./catalog`, `./executable`, and `./account` entries are bundled one by one for the model routes of [`@deepseek-ai/dsh-llm-agent-cli`](../../llm/llm-agent-cli/README.md) and for the [agent CLI catalog](../agent-cli-catalog/README.md). Each bundle carries its own copy of `AcpAgentError`, so `account.ts` recognizes a CLI that `locateAgent` did not find by the shared `HarnessError` base and the code `ACP_AGENT_NOT_INSTALLED`, not by the class.

<a id="command-lines"></a>
### Command lines

```text
copilot  --acp --available-tools=view,grep,glob --deny-tool=write --deny-tool=shell --deny-tool=url --deny-tool=memory --disable-builtin-mcps [--model=<id>]
grok     agent --no-leader --agent-profile=<package>/grok-read-only.md [--model=<id>] stdio
droid    exec --output-format acp --only-tools Read,Grep,Glob
opencode acp --pure
```

OpenCode has no option for its tools, so `OPENCODE_CONFIG_CONTENT` defines the agent `dsh-read-only`, whose rules deny everything except reading and searching, and the run is refused unless the session reports that agent as its mode. OpenCode merges that definition over its global file, and a rule by name in a file can outrank the general denial. The definition therefore also denies each acting permission by name, and `OPENCODE_DISABLE_PROJECT_CONFIG` leaves the workspace's files out; `OPENCODE_CONFIG_PROJECT_DISABLE` is set as well, for a later version that may rename it. `OPENCODE_PERMISSION` carries the same rules for every agent, which also replaces an inherited value. Language servers are off, because they are programs that OpenCode would start or download. `GROK_FOLDER_TRUST=1` keeps Grok's folder trust on whatever the user's setting is. `--no-leader` keeps Grok in the process dsh owns instead of a shared one. Copilot, Grok, and OpenCode also receive the variable that stops them from updating themselves during a run.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Subagent subsystem](../../../docs/subsystems/subagent.md) — the service and provider contracts and terminal results.
- [ACP subagent provider](../subagent-acp/README.md) — the protocol client these providers share, and the provider for any other ACP command.
- [Antigravity subagent provider](../subagent-antigravity/README.md) — the sibling for a CLI without ACP.
- [Model providers](../../../docs/user/guide/providers.md#coding-plans-with-a-key) — plans that give a key and need no plugin.

-----

<a id="model-experience"></a>
## Model Experience

### Child request

#### What the model sees

The CLI's agent receives the task's text blocks as one user message in a new session, with the CLI's own system prompt, rules files, and settings, and the reading tools the catalog leaves it. Grok also receives the text of `grok-read-only.md`.

#### Token effect

The child uses the quota of the plan the CLI is signed in with. Its tokens do not enter the parent's context.

#### KV Cache effect

Independent of the parent request cache.

### Parent scheduling and results, indirectly

#### What the model sees

Through `dsh-tool-subagent`, the parent model receives the child's name, then the answer or a failure notice with its stop reason and safe diagnostic. When the CLI has no sign-in, the diagnostic asks the model to have the user run the sign-in command. A failed or cancelled run also returns the answer text received so far. Tool activity, stderr, and the CLI's own error text are not copied.

#### Token effect

Parent input grows by the start acknowledgement and the completion notice.

#### KV Cache effect

Both append after the reusable parent request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Read-only only** — a mode that edits files is deferred.
- **Read-only depends on the CLI** — dsh does not sandbox the process, and it sees only the tool calls the CLI reports.
- **Factory Droid follows its documentation** — it was not run while this package was written. Its options and tool kinds can differ; an unknown tool kind ends the run.
- **Kiro is left out** — its ACP command line has no option that restricts its tools, and `--workspace-trust=untrusted` is not a sandbox, so dsh could not keep it read-only.
- **A tool defined in your own OpenCode configuration is not covered** — a global file that allows such a tool by name under the agent `dsh-read-only` keeps it allowed; its reported kind still ends the run.
- **OpenCode's managed and organization configuration come after dsh's rules** — OpenCode 1.19.4 merges the folder that the machine's administrator manages (`%ProgramData%\opencode` on Windows, `/etc/opencode` on Linux, `/Library/Application Support/opencode` on macOS) and the remote configuration of an OpenCode organization you signed in to after dsh's rules; that organization is the one recorded in OpenCode's database, which `OPENCODE_DB` can move. A rule there takes effect. One that allows an acting tool still ends the run when the tool reports its kind, but one that lets `read`, `grep`, and `glob` reach files outside the workspace or `.env` files goes unnoticed, because they report kinds that dsh accepts.
- **Droid cannot list directories** — its listing tool is left out, because the kind it reports is not known.
- **VS Code can answer for Copilot on Windows** — VS Code puts its own `copilot.exe` on `PATH`, which starts the GitHub Copilot CLI it finds and otherwise offers to install it in a terminal. dsh uses it when it comes first; set `executable` to the CLI's own `copilot.exe` to leave it out.
- **The parent model is not told that a subagent is read-only** — the delegation tool's description is the same for every provider.
- **The CLIs are not bundled** — each version is whichever is installed.
- **Sessions are kept by the CLI** — delegated runs can appear in its own history.
- **A CLI can hold more than one sign-in** — dsh cannot tell whether a run used the plan or an API key configured in the CLI.
- **One process, session, and turn per run** — there is no follow-up, resume, or progress stream, and no wall-clock timeout.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
