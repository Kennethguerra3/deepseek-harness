---
description: "Read-only model route that answers a Session's conversation through Codex, signed in with your own ChatGPT plan."
kind: "package-bundle"
---

# @deepseek-ai/dsh-llm-codex

English | [中文](README.zh.md)

## Summary

Choose Codex in the model picker and get the answer, streamed, from the Codex that this bundle installs, signed in with your own ChatGPT plan. Each message starts Codex once, in the Session's folder and inside Codex's read-only sandbox, with the whole conversation as its task. dsh refuses every approval that Codex asks for and ends a request in which Codex starts a step that does more than read. dsh's tools and access mode do not reach Codex, and dsh never reads Codex's sign-in files.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The package is an experimental Official bundle that dsh installs on demand, like the [Codex subagent provider](../../subagent/subagent-codex/README.md#use-this-package): **Plugins** lists it offline, and switching it on installs it, with Codex, through the ordinary bundle installer. Its route starts off, so turn on the row `llm-codex` too. Sign in once, in a terminal on the computer where dsh runs: run `codex login` and sign in with ChatGPT. Any Codex CLI that uses the same Codex home folder (`CODEX_HOME`, or `~/.codex` when it is not set) shares that sign-in with the route; when the row's `env` sets `CODEX_HOME`, sign in with the same value. dsh does not sign in or out for you.

| Row | Provider in the model picker | Codex that runs | Sign-in command |
|---|---|---|---|
| `llm-codex` | `codex-cli`, **Codex (subscription)** | The `@openai/codex` package of [`@deepseek-ai/dsh-subagent-codex`](../../subagent/subagent-codex/README.md), not a `codex` on `PATH` | `codex login` |

The model picker lists `default`, which runs Codex with its own model setting, and each id in `models`, which reaches Codex as the thread's model. Every model carries a **Read-only** label and a description that says dsh's tools are not available with it. The answer streams into the chat as Codex writes it: every agent message except commentary, with a blank line between messages.

Before each request, dsh runs `codex login status` in the Session's folder and starts Codex only when the command reports a ChatGPT sign-in. Only the sign-in method leaves that check: dsh never reads `auth.json` or any token.

While the row runs, it also registers its Codex with the agent accounts service under the id `llm-codex`. The **Agent accounts** page and the Codex card under **Models → Subscriptions** then show the sign-in of the Codex that this route runs, read with the same `codex login status` and the row's `env`, in place of the [agent CLI catalog](../../subagent/agent-cli-catalog/README.md)'s entry, which looks for a `codex` on `PATH`.

The route serves only the conversation of an open Session whose folder is on this computer:

- An auxiliary request, such as a Session title, a compaction summary, a review, or a translation, fails with `UNSUPPORTED_OPTION` before Codex starts, so it does not spend your plan in the background. Choose another model for those tasks in **Settings**.
- A Session that works on an execution host, or whose folder no longer exists, fails with `AGENT_CLI_NO_WORKSPACE`.
- A request that sets `temperature` or a non-empty `stop` list fails with `UNSUPPORTED_OPTION`, and one that sets a reasoning effort fails with `UNSUPPORTED_REASONING_EFFORT`. An image fails with `UNSUPPORTED_CONTENT`.
- No failure is retried, because running an agent again repeats its work.

| Failure | Code | What to do |
|---|---|---|
| Codex is not signed in, or it is signed in with an API key or another method than ChatGPT | `MISSING_CREDENTIAL` | Run `codex login` in a terminal, sign in with ChatGPT, and send the message again |
| `codex login status` could not start, did not finish within `statusTimeoutMs`, or printed a status that dsh does not recognize | `AGENT_CLI_FAILED` | Run `codex login status` in a terminal and read what it reports |
| Codex did not confirm its read-only sandbox, asked for an approval, or started a step that does more than read | `AGENT_CLI_READ_ONLY_VIOLATION` | Check the folder for changes: a step that started may already have run |
| Codex reached a usage limit of your ChatGPT plan | `QUOTA` | Wait until the limit resets, or choose another model |
| The conversation does not fit in the context window of the Codex model | `CONTEXT_WINDOW_EXCEEDED` | Start a new Session, or choose another model |
| The answer passed `maxOutputLength` | `AGENT_CLI_OUTPUT_LIMIT` | Ask for a shorter answer, or raise `maxOutputLength` |
| Codex stopped, crashed, or ended without an answer | `AGENT_CLI_FAILED` | Read the fixed facts in the message: the stage, the category, and the HTTP status or exit code when they are known |
| You stopped the request | `ABORTED` | None |

The message of a failure holds fixed facts only, never text that Codex wrote.

```yaml
- id: llm-codex
  name: '@deepseek-ai/dsh-llm-codex'
  config:
    models: [gpt-5-codex]
```

| Field | Default | Meaning |
|---|---|---|
| `displayName` | `Codex (subscription)` | Provider name in the model picker |
| `models` | `[]` | Codex model ids offered besides `default` |
| `env` | `{}` | Entries layered over dsh's environment without credentials, such as `CODEX_HOME` |
| `contextWindow` | `128,000` | Context window shown for every model |
| `disposeGraceMs` | `3,000` | Grace between the termination tiers of a Codex process |
| `statusTimeoutMs` | `15,000` | Time that `codex login status` has to report the sign-in |
| `maxOutputLength` | `1,048,576` | Most answer text kept for one request, in UTF-16 code units |

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`index.ts`](src/index.ts) registers one `AgentCliAdapter` of [`@deepseek-ai/dsh-llm-agent-cli`](../llm-agent-cli/README.md) on `ctx.llm`, with the route instructions of [`instructions.ts`](src/instructions.ts). That adapter checks each request, renders the conversation into one task text after those instructions, and turns the driver's events into one text block. The same package's `ContextSessionFolders` finds the folder of the request's Session from its Agent and the working-directory service. While `ctx.agentAccounts` is loaded, `index.ts` also registers the `CodexAccount` of the `./account` entry of [`@deepseek-ai/dsh-subagent-codex`](../../subagent/subagent-codex/README.md), through the `registerRouteAccount` of `@deepseek-ai/dsh-llm-agent-cli`, under the plugin name `llm-codex`, which is the row that the catalog's activation of this route turns on, so the registry lists it in place of the catalog's candidate.

[`driver.ts`](src/driver.ts) implements `AgentCliDriver` for Codex. [`sign-in.ts`](src/sign-in.ts) first runs `codex login status`, whose output the `./codex` entry of [`@deepseek-ai/dsh-agent-accounts`](../../subagent/agent-accounts/README.md) reads. The driver then starts the run with `startCodexRun` of the `./run` entry of [`@deepseek-ai/dsh-subagent-codex`](../../subagent/subagent-codex/README.md), in the wire mode `read-only`, which no Profile can select. [`answer.ts`](src/answer.ts) keeps the answer text that the wire hands out until the reader takes it, within `maxOutputLength`.

The read-only setup has five layers:

1. Both processes start through the package-local Codex wrapper with fixed arguments, `login status` and `app-server --stdio`, without any flag that changes the sandbox or the approvals.
2. `thread/start` asks for `approvalPolicy: "never"` and `sandbox: "read-only"`. dsh sends the task with `turn/start` only after the response reports the policy `never` and a `readOnly` sandbox without network access.
3. dsh declines every `item/commandExecution/requestApproval` and `item/fileChange/requestApproval`, grants no permission to `item/permissions/requestApproval`, and ends the run.
4. An item of type `fileChange`, `mcpToolCall`, `dynamicToolCall`, `collabAgentToolCall`, `webSearch`, or `imageGeneration` ends the run when Codex reports it, and no answer text follows it.
5. The sign-in check lets a request run only on a ChatGPT sign-in.

Each request is tracked from before its sign-in check. Unloading the row aborts its running requests and waits until each process, including one that is still starting, has exited.

</details>

<a id="further-exploration"></a>
## Further Exploration

[Configure models](../../../docs/user/guide/providers.md) · [Agent CLI routes](../llm-agent-cli/README.md) · [Codex subagent provider](../../subagent/subagent-codex/README.md) · [LLM streaming](../../../docs/subsystems/llm-streaming.md)

<a id="model-experience"></a>
## Model Experience

### Task text

#### What the model sees

The model is Codex's own model, behind Codex's own instructions and tools, which dsh neither sees nor changes. dsh sends it one text input per request through `turn/start`: the section below, then the conversation format and the conversation elements that [`@deepseek-ai/dsh-llm-agent-cli`](../llm-agent-cli/README.md#model-experience) renders, unchanged. Unlike the section of the ACP routes, this one tells Codex to read and search with shell commands that only read, because those are the tools Codex reads with and its read-only sandbox lets them run. `thread/start` adds no instructions: it sends only `cwd`, `ephemeral`, `approvalPolicy`, `sandbox`, and `model` when a model other than `default` is chosen.

##### Route instructions text

```markdown
# Read-only Codex route

You are answering through Codex, which runs outside the application that holds this conversation. The tools that the application's system message describes are not available to you on this route: do not try to call them. To read and search files in the current folder, run shell commands that only read, such as listing, searching, and printing files. Your sandbox is read-only: it blocks every change to files and network access. Do not edit files, apply patches, search the web, call MCP tools, start subagents, or generate images; the application ends the request when any of those starts. If the task needs a change to files or access to the network, say so and stop.
```

#### Token effect

A fixed section of about 320 tokens, the route instructions and the conversation format, then the whole conversation again on every request, with an element wrapper of about ten tokens per message. Codex adds its own instructions and tools, which dsh does not see.

#### KV Cache effect

Append-only after the fixed section: a request that extends the conversation repeats the earlier elements unchanged. Each request starts a new ephemeral Codex thread, so any reuse comes from the model vendor's prompt cache, not from Codex.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The terms of Codex apply** — the route is meant for your personal use, on your own computer, of Codex that you signed in to with your own ChatGPT plan. Do not offer it as part of a hosted or commercial service. This is not legal advice.
- **Read-only, without dsh's tools** — Codex answers with its own tools, inside its read-only sandbox, which is set to block file changes. dsh checks that Codex reports that sandbox; it does not guarantee that the sandbox blocks every change. dsh's tools, skills, and MCP servers are not available to Codex.
- **dsh's access mode does not reach Codex** — Codex runs with your account's permissions inside its own sandbox, and the access mode chosen in dsh does not change what it may read.
- **The item layer detects; it does not prevent** — Codex reports an item as it starts it, so a step that does more than read can have acted before dsh ends the run.
- **The sandbox is Codex's** — dsh checks that Codex reports its read-only sandbox, not how the sandbox holds on each operating system. The field `activePermissionProfile` of the `thread/start` response is not checked.
- **Codex's own configuration still applies** — dsh does not read or override Codex's configuration, so MCP servers configured there can start, and Codex can read files outside the folder. What Codex reads goes to OpenAI.
- **Codex's reads are not in the Session log** — the log records the task text and the answer, not the files that Codex read or the commands it ran to write it.
- **Conversation only** — titles, compaction, reviews, and other auxiliary tasks need another model.
- **Two processes per message** — each request runs `codex login status`, then starts a new app-server and a new thread, which adds their startup time, and sends the whole conversation again.
- **No usage figures** — the route reports no token usage.
- **Text only** — every model is declared text-only, and `maxTokens` does not reach Codex.
- **This computer only** — a Session on an execution host cannot use this route.
- **Context windows are configured, not read** — `contextWindow` supplies the value for every model.
- **One account entry per row, under a fixed id** — the route registers its Codex under its plugin name, `llm-codex`. A subagent provider configured with the name `llm-codex` cannot register beside it. When the provider registers first, the route still answers, the Host log warns that Settings shows another registration under `llm-codex`, and Settings shows the provider's Codex in the route's place; when the route registers first, the provider's registration fails and only reaches the log.
- **Only a ChatGPT sign-in runs the route** — with an API key or any other sign-in, Settings shows the route's entry as signed in with that method, a warning that the route won't run, and `codex login`, and each request fails with `MISSING_CREDENTIAL` until Codex is signed in with ChatGPT.
- **A large download** — the bundle depends on `@deepseek-ai/dsh-subagent-codex`, so switching it on installs Codex with its native binary for this platform, about 380 MB on Windows x64.
- **Codex's diagnostics go to the Host** — what Codex writes to its standard error reaches the standard error of the dsh Host, not the chat.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The tests run the route against a scripted Codex, `tests/mock-codex.ts`, started as a real process in place of the package-local wrapper; no real Codex ran. A control test grants each approval and shows that the scripted Codex then writes into the folder, which this route never allows. The icon is the one of the Codex subagent provider.

</details>
