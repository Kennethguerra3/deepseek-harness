---
description: "The one-shot Antigravity subagent provider for users delegating a task to the signed-in Antigravity CLI and for maintainers of its configuration, permissions, and failure reports."
kind: "package-bundle"
---

# @deepseek-ai/dsh-subagent-antigravity

English | [中文](README.zh.md)

## Summary

Enable `@deepseek-ai/dsh-subagent-antigravity` to delegate a task to Google's Antigravity CLI (`agy`) installed and signed in on the computer where dsh runs. Each delegation starts one unattended Antigravity agent in the parent Session's workspace and returns its answer or a safe failure diagnostic. Runs are read-only unless the configuration names a mode. Antigravity keeps its own sign-in, plan, and tools; dsh never reads its credentials. It is a subagent, not a model route: Antigravity's models do not appear in the model picker.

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

Install the Antigravity CLI, run `agy login` once in a terminal, then enable **Antigravity subagent** on the Web or Desktop Plugins page. **Settings → Agent accounts** shows whether the CLI is signed in.

### Installing the Bundle

The bundle ships with dsh, switched off, and is listed on the Plugins page under **Experimental**, after expanding the list. Its layer registers the provider and the global tool `subagent_antigravity`; the CLI starts only on delegation. The layer inserts Host rows only, so any profile can select it.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `providerName` | `antigravity` | Registry name on `ctx.subagents`; each mounted instance needs its own, and `llm-claude-code` is reserved |
| `executable` | `agy` | The CLI: an absolute path, or a name looked up on `PATH` for each run |
| `model` | the CLI's setting | Model slug as `agy models` lists it, such as `gemini-helium-low`; a value that starts like an option, such as `--dangerously-skip-permissions`, is rejected |
| `mode` | read-only | `accept-edits` approves edits of workspace files; `auto` also approves what runs inside the CLI's terminal sandbox |
| `env` | `{}` | Explicit child environment over the credential-scrubbed parent environment |
| `disposeGraceMs` | `3000` | Grace between the termination tiers of a CLI process |
| `maxEventLength` | `8388608` | Longest event line accepted from the CLI, in UTF-16 code units |
| `maxAnswerLength` | `1048576` | Longest answer text accepted from the CLI, in UTF-16 code units |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-subagent-antigravity) lists every accepted field.

### Permissions

Without `mode`, a run is read-only. The provider passes `--settings` for that run only, with the CLI's `auto` mode switched off, access outside the workspace switched off, and deny rules for every file write, command, MCP tool, browser action, and web page. The CLI documents that deny rules win over every mode and allow rule. The explicit mode matters: when nothing sets one, the CLI starts headless runs in `auto`, which edits files and runs commands without asking.

The CLI's rules cover kinds of access and cannot say "nothing else", so tools without a kind, such as image generation, scheduling, or subagents, need a second check. The provider reads every tool step the CLI reports and ends the process with a `read-only` failure at the first tool that is neither a reading tool nor one the rules deny, or at a denied tool that finished anyway. Web search is among them, because a query can carry workspace content away. An attempt the CLI denies does not end the run; the agent continues and can say so.

The agent lists and searches files with commands, so a read-only run opens only files whose path it knows. Name the files in the task.

Hooks are outside these limits. The CLI runs the commands in `~/.gemini/config/hooks.json`, in the workspace's `.agents/hooks.json`, and in installed plugins, during read-only runs too, and has no session setting that turns them off. Review them before delegating in a workspace you do not trust.

With `accept-edits` or `auto`, the provider passes no settings and checks no tools: the user's own `~/.gemini/antigravity-cli/settings.json` decides the rest, including its `permissions.allow` rules. Nobody can answer a permission prompt in a headless run, so the CLI denies an action that would need one, continues, and can still finish successfully; its notice goes to Host stderr.

Before publishing a run, the provider also checks the permission mode in the CLI's `init` event. A read-only run accepts `request-review` or `strict`; a run with a `mode` also accepts `proceed-in-sandbox`. Any other or missing value, `always-proceed` included, ends the process with a `permission-mode` failure. The CLI reports `request-review` for `accept-edits` and `auto` too, so this check does not show which mode is active. The provider never passes `--dangerously-skip-permissions` and offers no option for it. dsh's own permission mode does not reach the child.

### What you get

The parent Agent receives the child's name when the task is accepted and a completion notice with the answer, or with the stop reason and diagnostic. Cancelling a run ends the CLI process; changes it already made stay.

### Failure and recovery

A diagnostic names only the stage, category, reported status, and process exit. What the CLI itself said, such as an unknown model name, stays in the Host log.

| Category | Meaning and next step |
|---|---|
| `executable-not-found` | `executable` names no program on `PATH`; install the CLI or set its absolute path |
| `product-error` | The CLI reported a failed run; read its message in the Host log |
| `permission-mode` | The CLI reported broader permissions than the configuration allows; set `toolPermission` to `request-review` in the CLI's settings |
| `read-only` | A read-only run used a tool that does more than read, named in the Host log; narrow the task, or set `mode` when the change is wanted |
| `output-limit` | An event line or the answer exceeded `maxEventLength` or `maxAnswerLength` |
| `process`, `process-start` | The process ended before its result, or could not start |
| `invalid-result`, `protocol` | The run succeeded without an answer, or printed something other than its documented events |

While [`ctx.agentAccounts`](../agent-accounts/README.md) is loaded, the provider registers the CLI there and Settings shows the result of `agy login --status`, which reports and exits without opening a sign-in. After a `product-error` or `process` failure the provider runs it again; when it reports no sign-in, the failure becomes `AGENT_ACCOUNT_SIGNED_OUT` with the `agy login` command for the user. The status line names the account's email address, which never leaves the provider.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

Google's [terms](https://antigravity.google/terms) permit running the unmodified CLI in headless mode and calling it as a subagent from another harness, and forbid repurposing it as a raw model proxy for an external agent loop. The provider therefore hands over a whole task and leaves the agent loop, prompt, and tools to Antigravity. Do not turn this package into a model route.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: configuration, provider and account registration, CLI lookup |
| [`src/run.ts`](src/run.ts) | Run lifecycle: arguments, publication, result, cancellation, teardown |
| [`src/events.ts`](src/events.ts) | Reader of the CLI's `stream-json` events |
| [`src/read-only.ts`](src/read-only.ts) | Settings of a read-only run and the check of its tool steps |
| [`src/account.ts`](src/account.ts) | Sign-in status from `agy login --status` |
| [`src/failure.ts`](src/failure.ts) | Error class, codes, and safe diagnostics |
| [`cordis.patch.yml`](cordis.patch.yml) | The layer that registers the provider and its delegation tool |

### Run flow

A run starts `agy --input-format stream-json --output-format stream-json --disable-slash-commands --no-server`, plus `--model=<slug>` when configured, and either `--mode=<mode>` or the read-only `--settings=<JSON>`. The task is one JSON line on standard input, which then closes. `--no-server` keeps the agent inside the process dsh owns instead of a shared server that would outlive the run. The run is published at the CLI's `init` event, once its permission mode is accepted, and settles at its `result` event.

The `result` event's `usage` gives the run's token counts. The provider copies `input_tokens` and `output_tokens` into the result's `usage` when they are non-negative integers and drops any it cannot read; `input_tokens` excludes the `cache_read_tokens` the CLI reports separately, and thinking tokens are not copied. A failed or cancelled turn keeps the counts its `result` event carried. A run whose `result` has no readable count returns no `usage`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Subagent subsystem](../../../docs/subsystems/subagent.md) — the service and provider contracts and terminal results.
- [Codex subagent provider](../subagent-codex/README.md) — the sibling provider this one follows.
- [Antigravity headless mode](https://antigravity.google/docs/cli/headless) — the CLI interface this provider uses.

-----

<a id="model-experience"></a>
## Model Experience

### Child request

#### What the model sees

The Antigravity agent receives the task's text blocks as one user message in a new conversation, with the CLI's own system prompt, tools, rules files, and settings. dsh adds nothing.

#### Token effect

The child uses the Antigravity plan's quota. Its tokens do not enter the parent's context.

#### KV Cache effect

Independent of the parent request cache.

### Parent scheduling and results, indirectly

#### What the model sees

Through `dsh-tool-subagent`, the parent model receives the child's name, then the answer or a failure notice with its stop reason and safe diagnostic, after the [sign-in text](../agent-accounts/README.md#model-experience) when the CLI is signed out. A failed or cancelled run also returns the text of the agent's latest message. Tool activity, stderr, and the CLI's own error text are not copied; the reported token counts reach the parent's log as notice metadata the model does not see.

#### Token effect

Parent input grows by the start acknowledgement and the completion notice.

#### KV Cache effect

Both append after the reusable parent request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One process, conversation, and turn per run** — there is no follow-up, resume, or progress stream.
- **Conversations are kept by the CLI** — headless `agy` has no option to skip saving; delegated runs appear in `agy conversations list`.
- **Read-only depends on the CLI** — it enforces the deny rules and reports the tools it uses; dsh does not sandbox the process. A tool the rules do not cover is reported as it starts, so it can have acted before the process ends. Session settings may replace the user's own `permissions` instead of adding to them, so a user's `deny` rule for reading a workspace file may not apply. The task is on standard input before the `init` event is checked.
- **No plan mode** — the CLI ignores `--mode plan` while slash commands are off, and the provider keeps them off so that a task starting with `/` stays a task.
- **The CLI is not bundled** — its version is whichever is installed, and it updates itself. The event format was checked against 1.6.5.
- **The sign-in method is read from one status line** — `Google OAuth` shows as a subscription, although an organization's Google Cloud project can pay for such an account.
- **No wall-clock timeout or rollback** — the caller cancels long work, and changes made before that stay.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
