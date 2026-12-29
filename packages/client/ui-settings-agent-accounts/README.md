---
description: "The Agent accounts page in dsh web Settings: one read-only card per agent CLI that a subagent provider registered, with its sign-in state, method, and the terminal command that signs it in."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-agent-accounts

English | [中文](README.zh.md)

## Summary

Open **Settings** and select **Agent accounts** to see whether the Claude Code and Codex CLIs behind dsh's subagents are signed in, and how: by subscription, with the plan name when the CLI reports one, or by API key. A CLI that is not signed in shows the command to run in a terminal. The page reads and re-checks; it never signs a CLI in or out. It exists while the Host serves the `agentAccounts` Remote of [`@deepseek-ai/dsh-agent-accounts`](../../subagent/agent-accounts/README.md) and the current Peer may list it, which the owner always may.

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

The page reads every registered CLI when it opens and shows placeholder cards while it waits. Each card shows the product, a state (**Signed in**, **Not signed in**, or **Status unknown**), the sign-in method, and one line of guidance: an API key sign-in notes that runs bill the vendor's API account, a CLI that is not signed in shows its sign-in command, such as `claude auth login`, and notes that runs may fail until the user signs in and that the command runs on the computer where dsh runs, and an unknown state notes that runs still start. When the provider's run environment moves the CLI's configuration folder, the card says so and names the variable, such as `CLAUDE_CONFIG_DIR`, so the user signs in from a terminal where it has the same value; the Host sends only the variable's name and whether it is set, never the folder. When two providers register the same CLI, each title adds the provider id, such as **Claude Code (claude-work)**, and so do the card's accessible name and its **Check again** label. **Check again** runs one CLI's status command again, bypassing the Host's cached status; while it runs the card shows **Checking…**, and a check that does not reach the Host keeps the previous status with a notice. A read that fails offers **Retry**, and a page with no registered CLI says to turn on the Claude Code or Codex subagent. The page reads again after the connection to the Host resets, once it has read.

The [web-app bundle](../../bundle/web-app/cordis.patch.yml) loads the page:

```yaml
- id: ui-settings-agent-accounts
  name: '@deepseek-ai/dsh-client-ui-settings-agent-accounts'
```

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half is an empty `apply`, present only so the package holds a Loader row the client module system serves the browser half for. The browser half registers the `settings.agentAccounts` dictionaries, and inside `ctx.inject(['remote:agentAccounts'])` builds one `AgentAccountsController` over the Remote's `list` and `refresh`. The controller shares one list read between concurrent loads, runs at most one re-check per CLI, and drops answers that arrive after a connection reset or after the plugin unloads by comparing a generation it advances on both. The page registers into `settings.section` with id `agent-accounts` and order 30 through `ctx.remoteAccess.whenAccess('agentAccounts/list')`. `AgentAccountsSection` reads the controller's store through the injected Hook and maps each closed status union to its dot, label, method, and guidance. The first read renders a list skeleton marked busy for assistive technology, and a product that appears on more than one card is titled with each provider id.

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Dictionaries, the access gate, the connection-reset reread, and the `settings.section` registration |
| [`src/client/agent-accounts-controller.ts`](src/client/agent-accounts-controller.ts) | The page state, the shared list read, and per-CLI re-checks |
| [`src/client/AgentAccountsSection.tsx`](src/client/AgentAccountsSection.tsx) | The page and its cards |
| [`src/client/locales.ts`](src/client/locales.ts) | Copy in eight languages |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Agent accounts](../../subagent/agent-accounts/README.md) — the Host Service and Remote the page reads.
- [ui-settings](../ui-settings/README.md) — the settings shell and the `settings.section` slot the page registers into.
- [Remote access](../../api/remote-access/README.md) — the Peer access gate around the registration.
- [Remotes](../../api/remotes/README.md) — the Client assembly that mounts the `agentAccounts` namespace.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side settings surface that registers no model surface.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Read-only** — the page cannot sign a CLI in or out; it shows the command to run in a terminal.
- **No live updates** — a sign-in made in a terminal appears on the next read: reopening the page, **Check again**, **Retry**, or a connection reset.
- **Plan names stay verbatim** — the plan is the vendor's own name, such as `max`, and is not translated.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
