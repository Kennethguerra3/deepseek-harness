---
description: "Host Service `ctx.agentAccounts`: product subagent providers and the model routes over agent CLIs register the vendor CLI they launch, the Service reads each CLI's state by running one fixed read-only command, Settings shows the result, and a provider explains a failed run with the sign-in command when its CLI reports no sign-in."
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-accounts

English | [中文](README.zh.md)

## Summary

Product subagent providers and the model routes over agent CLIs run vendor CLIs that keep their own sign-in. Each registers one with `ctx.agentAccounts`, which runs the CLI's read-only status command, such as `claude auth status --json` or `codex login status`, and keeps only the state, sign-in method, and plan name. Settings shows a card per CLI. Runs never wait for a check: when a run fails and a new check reports no sign-in, the provider reports `AGENT_ACCOUNT_SIGNED_OUT` with the sign-in command. The Service never signs a CLI in or out, nor reads a credential file.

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

A product subagent provider or a model route injects `agentAccounts` optionally and registers its CLI once; the registration lasts until the plugin unloads or disposes the returned handle.

### When to choose it

Register from a subagent provider or a model route whose CLI signs the user in and keeps the credentials, so dsh can only ask the CLI whether it is signed in. The [Claude Code](../subagent-claude-code/README.md), [Codex](../subagent-codex/README.md), [Antigravity](../subagent-antigravity/README.md), and [ACP agent CLI](../subagent-acp-agents/README.md) providers and the [Claude Code](../../llm/llm-claude-code/README.md), [Codex](../../llm/llm-codex/README.md), and [agent CLI](../../llm/llm-agent-cli/README.md) model routes do; each route registers under its plugin name, which is the row that the catalog's activation of the route turns on. Both Claude Code plugins build their registration from `ClaudeCodeAccount` in the `@deepseek-ai/dsh-agent-accounts/claude-code` entry, which resolves the executable in the Agent SDK's order and parses `claude auth status --json`; `claudeCodeExecutable(import.meta.url)` resolves the SDK from the calling package. The `./codex` and `./antigravity` entries hold the status arguments, sign-in command, and parser that the Codex and Antigravity providers share with the catalog. A CLI app plugin that also runs account operations, such as a sign-in flow started from the page, uses [`@deepseek-ai/dsh-cli-account`](../../connector/cli-account/README.md) instead.

### Minimal configuration

The [base bundle](../../bundle/base/cordis.patch.yml) loads the Service in every profile built on it, beside the `subprocess` service it injects:

```yaml
- id: agent-accounts
  name: '@deepseek-ai/dsh-agent-accounts'
```

| Field | Default | Meaning |
|---|---|---|
| `statusTtlMs` | `60000` | How long a status answers Settings' `list()` before the command runs again; `0` runs it for every read. `refresh(id)` and a failed run always run it again |
| `statusTimeoutMs` | `15000` | Deadline in milliseconds for one status check: the lookup of the CLI, its status command, and the exit of its process range; a check that has not finished by then is stopped and reports `unknown` |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-agent-accounts) is the exhaustive source for every accepted field. A value below its minimum or above 2147483647 fails at load.

### Register a CLI

The provider registers inside an optional `ctx.inject`, so it also loads in a composition without the Service:

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { AgentCliAccountHandle, AgentCliAccountProvider } from '@deepseek-ai/dsh-agent-accounts'

// The provider's own account class; the contract follows this example.
declare const VendorAccount: new () => AgentCliAccountProvider

export function apply(ctx: Context): void {
  let account: AgentCliAccountHandle | undefined
  ctx.inject(['agentAccounts'], (scope) => {
    scope.effect(() => {
      const handle = scope.agentAccounts.register(new VendorAccount())
      account = handle
      return () => {
        account = undefined
        handle.dispose()
      }
    }, 'vendor: agent account')
  })
  // After the product fails to start or fails a run:
  // throw await account?.explainFailure(error, error.message, request.signal) ?? error
}
```

The registered object implements `AgentCliAccountProvider`, whose `id` is an `AgentCliId`:

- `id` is the name of the plugin instance that launches the CLI: the subagent provider name, or `llm-claude-code` for the Claude Code model route. It must be unique; a second registration under one `id` throws `AGENT_ACCOUNT_DUPLICATE`. The Claude Code subagent and the Claude Code model route have different ids and one card each, because each runs the CLI with its own executable and environment and so may use another sign-in.
- `product` and `loginCommand` are what Settings shows, such as `Claude Code` and `claude auth login`. The Host never runs `loginCommand`.
- `configDirVariable` names the variable that moves the CLI's configuration folder, where its sign-in lives (`CLAUDE_CONFIG_DIR` or `CODEX_HOME`). `customConfigDir` says whether the provider's run environment sets it. Settings receives the name and the boolean, never the folder, and asks the user to sign in from a terminal where the variable has the same value.
- `statusCommand()` returns the fixed argv, the provider's own environment entries, and the termination grace. The Service layers the entries over the subprocess service's credential-scrubbed parent environment exactly as for the provider's runs, so the status describes the sign-in a run would use; an `undefined` entry removes a parent variable that the provider's runs do not inherit. It may be asynchronous, so a provider can look its executable up as it does for a run. It returns `undefined` when the CLI is not installed, which reports `not-installed`.
- `readStatus(output)` classifies the finished command into `signed-in` (with an optional `method` and `plan`), `signed-out`, `unverifiable`, or `unknown`, and builds the result only from fields it recognizes. `unverifiable` is for a CLI that answered its status command but has none that reports a sign-in, such as one asked for its version.
- `quota`, when present, says where the subscription's usage limits come from: `{ kind: 'requests' }` when the plugin reads them from its own requests and reports each with `handle.reportQuota(window)`, or `{ kind: 'command', command, read }` for a read-only command that prints them. The usage limits section below describes both.

`handle.explainFailure(cause, detail, signal)` is for a run that has already failed. It waits for a status check that starts after the call, never a cached status or a check already running, and resolves an `AgentAccountError` with `AGENT_ACCOUNT_SIGNED_OUT`, `cause` as its cause, and a message naming the product and `loginCommand` and ending with `detail` only when that check reports `signed-out`. It resolves `undefined` for every other state, after `dispose()`, or when `signal` aborts first; the provider then keeps its original failure. A provider calls it only for failures of the product itself, not for invalid input, cancellation, or a failure whose category already rules out a missing sign-in, such as a turn limit. `detail` reaches the model, so it holds only text that is safe there. A run that succeeds never causes a check, so a status that misreads a working setup cannot block a run.

### Register a candidate

`registerCandidate(candidate)` lists a CLI that a plugin would run while no loaded plugin registers it. An `AgentCliCandidate` is an `AgentCliAccountProvider` with `activations`, each naming the `bundle` that runs the CLI, the plugin `row` when the bundle runs several CLIs, the `role` (`route` or `subagent`), and whether the bundle loads `onDemand`. The call returns a disposer instead of a handle, because a candidate starts no run whose failure needs an explanation. It throws `AGENT_ACCOUNT_DUPLICATE` when the `id` is taken or another candidate has the same `product`. [`@deepseek-ai/dsh-agent-cli-catalog`](../agent-cli-catalog/README.md) registers one candidate for each CLI that official bundles run.

### Status checks

A check runs the command with `stdin` ignored, the user's home directory as its working directory, and both output streams collected up to 64 KiB each. The status therefore describes the sign-in seen from the home directory with the provider's environment, and it can differ from a project that brings its own credentials. A Claude Code project with `env.ANTHROPIC_API_KEY`, `apiKeyHelper`, or Bedrock in its `.claude/settings*.json`, or a Codex `model_provider` with its own key and no `codex login`, runs normally while its card shows **Not signed in**.

Each CLI runs at most one check and queues at most one more. `list()` joins either of them, or answers with a status newer than `statusTtlMs`. `refresh(id)` and `explainFailure` need a check that starts after their call, so they join the queued one or queue one behind the running check. A check reports `unknown` and logs one warning, with the CLI's id and the reason (`spawn`, `timeout`, `signal`, or `too-large`), when the command cannot start, the lookup and the command do not finish before `statusTimeoutMs`, or the command ends by a signal or prints more than 64 KiB; a check that unloading ends reports `unknown` without a warning. It also reports `unknown` when a provider method throws. When `statusCommand()` returns `undefined`, the check reports `not-installed` without starting a process or logging a warning. A warning about an error gives only the error's `code`, such as `spawn (ENOENT)`, never its message, which can quote a local path. The command's output never reaches a log, the Remote, or an error message.

### Usage limits

The Service keeps the subscription usage limits that a CLI reports with its requests or prints with a read-only usage command that the user runs from Settings. An `AgentQuotaWindow` holds only numbers and fixed words: the period (`five-hour`, `weekly`, `weekly-model`, or `other`), the share `used` from 0 to 1, the renewal time `resetsAt`, the `state` (`ok`, `warning`, or `reached`), and `observedAt`. The Service copies only these fields, so nothing else a provider attaches reaches Settings.

- A `requests` source reports a window with `handle.reportQuota(window)` whenever a request returns one. A later report of the same period replaces the earlier one, and a later report that is not `reached` also drops every earlier window without `resetsAt`, which would otherwise never expire. The Service ignores reports from a registration whose source is not `requests`, and after `dispose()`.
- A `command` source runs only when the user calls `refreshQuota(id)`, never on a schedule nor at `list()`, and only while the entry's status, as `list()` reads it, is `signed-in`. It runs with the bounds of a status check: the same deadline, output limit, home directory, and closed `stdin`. `read(output, observedAt)` returns the windows it recognizes; none, a missing executable, or a failed run report `unreported`. A failure logs `agentAccounts: <id> usage limit check failed: <reason>`, with the reasons of a status check; a lookup that throws a `HarnessError`, such as `AGENT_ACCOUNT_SCRIPT_ONLY` for a CLI installed on Windows only as a script, logs `check (<code>)`.
- A registration without a source shows the source of its product's candidate. It shows the report of the candidate's `command` source, because that command runs with dsh's own environment. With a candidate's `requests` source it shows its own report, which stays `pending`: its requests report nothing, and another plugin's requests may use another sign-in.

An entry's `quota` is absent when the CLI reports no usage limit. Otherwise its `report` is `pending` until the first report, `reported` with the windows whose `resetsAt` has not passed, or `unreported`. A report whose windows have all renewed is `pending` again. The windows live only in the Service's memory and start over when the Host restarts.

### The `agentAccounts` Remote

`list()` returns an `AgentAccountsView`, every registered CLI with its status in registration order. A candidate is hidden while a registration of its `product` exists, and every such registration takes the candidate's position; an entry has `candidate: true` when it is a candidate, and `activations` whenever a candidate of its product is registered. `refresh(id)` runs one CLI's command again, also for a hidden candidate, and returns its `AgentAccountEntry`. `refreshQuota(id)` runs the usage command that the entry shows, joins one already running, and returns the entry; it throws `AGENT_ACCOUNT_NO_QUOTA_COMMAND` when the entry shows no usage command, and `AGENT_ACCOUNT_QUOTA_NEEDS_SIGN_IN` when the entry's status is not `signed-in`. All three are owner-only. A browser signed in by QR code, pairing, or token link is an owner, so it reads the statuses and can refresh them; a [liveshare](../../experimental/liveshare/README.md) viewer is refused. [`@deepseek-ai/dsh-client-ui-settings-agent-accounts`](../../client/ui-settings-agent-accounts/README.md) renders them in Settings, and shows the `llm-claude-code` entry on the Claude Code model route's card on the Models page. The Remote sends no event when a registration changes; Settings reads the list again when the Host reports a plugin or model-adapter change.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Service owns each registration's cached status, the one check running for it, and the one check queued behind it; the provider owns the command and the meaning of its output. Every finished check replaces the cached status, and a queued check starts when the running one settles. `dispose` removes the registration, and the Service's lifetime signal aborts every running check when it unloads. Unloading completes only after every check has settled and every process range has exited, including ranges that outlived their deadline; a check requested after that starts no process. A check spawns through `ctx.subprocess` with a `deadline` from `@deepseek-ai/dsh-timeout`, waits for `done`, terminates the process range, and waits for its exit within the same deadline before it reads the collected output; a range still alive at the deadline reports `timeout` while its termination continues. `explainFailure` stops waiting when its caller's signal aborts, while the check it joined still finishes and updates the cache. Cache freshness compares `Date.now()` with the time the check started; no timer runs between reads. Candidates and providers share one map; `list()` merges them by `product` at each read, so a hidden candidate runs no check.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The `ctx.agentAccounts` Service, its config, `register` and `registerCandidate`, the running and queued checks, the usage limits, and the `list`, `refresh`, and `refreshQuota` Remote methods |
| [`src/status-command.ts`](src/status-command.ts) | One bounded status command run through the subprocess service |
| [`src/claude-code.ts`](src/claude-code.ts) | The `./claude-code` entry: the Claude Code CLI's registration, executable resolution in the SDK's order, and `auth status --json` parsing |
| [`src/codex.ts`](src/codex.ts) | The `./codex` entry: `codex login status` and its parsing, and whether the environment sets `CODEX_HOME` |
| [`src/antigravity.ts`](src/antigravity.ts) | The `./antigravity` entry: `agy login --status` and `agy usage`, and their parsing |
| [`src/error.ts`](src/error.ts) | `AgentAccountError` and its codes |
| [`src/types.ts`](src/types.ts) | The provider, status, entry, view, and handle types shared with Settings |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Subagent packages](../README.md) — the group this package and the product providers belong to.
- [Claude Code subagent](../subagent-claude-code/README.md), [Codex subagent](../subagent-codex/README.md), [Antigravity subagent](../subagent-antigravity/README.md), [ACP agent CLI subagents](../subagent-acp-agents/README.md), and the [Claude Code](../../llm/llm-claude-code/README.md), [Codex](../../llm/llm-codex/README.md), and [agent CLI](../../llm/llm-agent-cli/README.md) model routes — the plugins that register their CLI.
- [Agent accounts settings](../../client/ui-settings-agent-accounts/README.md) — the Settings page over the `agentAccounts` Remote.
- [Agent CLI catalog](../agent-cli-catalog/README.md) — the candidates for the CLIs of official bundles that are off.
- [Subprocess](../../subprocess/subprocess/README.md) — the runtime that spawns each status command and scrubs its parent environment.
- [CLI accounts](../../connector/cli-account/README.md) — the Service for CLI app plugins that run account operations from the Plugins page.

-----

<a id="model-experience"></a>
## Model Experience

### Signed-out failure

#### What the model sees

When a Claude Code or Codex run fails and the check that follows reports its CLI signed out, the provider reports the text below. A failure while the product starts reaches the model as the delegation tool's error result, in place of the start failure. A failure inside a started run reaches it in the completion notice: the run's diagnostic starts with the text, and the provider's own failure facts follow. In both, the original failure's safe text comes after the sign-in text, because the failure may have another cause. `<product>`, `<login command>`, and `<variable>` come from the registration, such as `Claude Code`, `claude auth login`, and `CLAUDE_CONFIG_DIR`; the sentence about the variable appears only when the provider's run environment sets that variable. The text leaves the sign-in to the user, because it opens an interactive browser flow. The Service adds nothing else to a model request.

##### Tool error result

```markdown
Error: <product> is not signed in. Ask the user to sign in with `<login command>` in a terminal; do not run it yourself. Subagent runs have `<variable>` set, so the sign-in must use the same value.
<startup failure>
```

##### Completion notice diagnostic

```markdown
<product> is not signed in. Ask the user to sign in with `<login command>` in a terminal; do not run it yourself.
<provider failure facts>
```

#### Token effect

About 30 tokens, or about 45 with the variable sentence, before the failure text, in one tool result or completion notice of a failed run. A run that succeeds adds nothing.

#### KV Cache effect

None; the text belongs to one tool result or completion notice appended to the parent's history, as the failure it explains does.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The status is read from the home directory, so a project whose own settings supply the credentials can show **Not signed in** while its runs work. If such a run fails for another reason while the home directory is signed out, the failure is still reported as signed out; the original failure stays the error's `cause` and its safe text follows the sign-in text. A provider skips the check when its product names an unrelated cause: a limit for Claude Code, and a limit, a service error, a content policy, or the sandbox for Codex.
- A failed run waits for one status check, up to `statusTimeoutMs`, or about twice that when it queues behind a running check, before its failure is reported.
- `claude auth status` writes `.claude.json` and a `backups/` directory in the Claude Code configuration directory, as any run of the CLI does; the Service does not prevent it.
- `codex login status` prints one line whose wording changes between Codex versions; a line the provider does not recognize reports `unknown`, and a failed run then keeps its original failure.
- A sign-in method other than the two classified ones, such as a cloud provider for Claude Code, shows as signed in without a method.
- The Claude Code executable is resolved in the Agent SDK's order: on Linux, musl before glibc when Node reports no glibc runtime and glibc first otherwise, so an install with both variants reports the one a run starts.
- The Service cannot sign a CLI in or out; Settings only shows the command to run in a terminal.
- Without the [agent CLI catalog](../agent-cli-catalog/README.md) and with no plugin that registers a CLI, Settings shows an empty page that offers to turn on the Claude Code model route and to open Plugins. The base bundle mounts the catalog, so its profiles list the catalog's CLIs instead.
- `agy usage` has no documented output sample. Its parser reads only a row with exactly one percentage and none of the words `used`, `usage`, `consumed`, or `utilization`, takes it as the share left, and ignores the row's period and renewal time, so an Antigravity window is always `other` without `resetsAt`. A format it does not recognize reports `unreported`.
- The Claude Code subagent provider reports no usage limit, so its entry shows the `requests` source of the Claude Code candidate with a report that stays `pending`.
- A Claude Code model route and a Claude Code subagent show two cards and run two checks even when both use the same sign-in; the route's card is titled **Claude Code (subscription)**. The Claude Code subagent provider rejects the name `llm-claude-code`, which is the route's id.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
