---
description: "The Agent accounts page in dsh web Settings: one read-only card per agent CLI that a subagent provider or model route registered, with its sign-in state, method, and the terminal command that signs it in; and the Claude Code (subscription) card on the Models page, with the switch that turns that route on."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-agent-accounts

English | [中文](README.zh.md)

## Summary

Open **Settings** and select **Agent accounts** to see whether the agent CLIs behind dsh's subagents and model routes are installed and signed in, by subscription (with the plan name when the CLI reports one) or by API key. A CLI that is not signed in shows the command to run in a terminal; the page never signs a CLI in or out. On **Settings → Models**, the **Claude Code (subscription)** card turns that model route on and off and shows its sign-in. Both need the Host's `agentAccounts` Remote from [`@deepseek-ai/dsh-agent-accounts`](../../subagent/agent-accounts/README.md); the switch is the owner's.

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

The page reads every registered CLI when it opens and shows placeholder cards while it waits. Each card shows the product, a state (**Signed in**, **Not signed in**, **Not installed**, **Installed, sign-in can't be checked**, or **Status unknown**), the sign-in method, and one line of guidance: an API key sign-in notes that runs bill the vendor's API account, a CLI that is not signed in shows its sign-in command, such as `claude auth login`, and notes that runs may fail until the user signs in and that the command runs on the computer where dsh runs, a CLI that is not installed says so instead of naming a sign-in command, a CLI whose sign-in can't be checked shows the command to use if a run asks for a sign-in, and an unknown state notes that runs still start. When the provider's run environment moves the CLI's configuration folder, the card says so and names the variable, such as `CLAUDE_CONFIG_DIR`, so the user signs in from a terminal where it has the same value; the Host sends only the variable's name and whether it is set, never the folder. The Claude Code model route's entry is titled **Claude Code (subscription)** and carries the states and guidance of its card on the Models page, described below, instead of the subagent guidance. When two subagent providers register the same CLI, each title adds the provider id, such as **Claude Code (claude-work)**, and so do the card's accessible name and its **Check again** label. **Check again** runs one CLI's status command again, bypassing the Host's cached status; while it runs the card shows **Checking…**, and a check that does not reach the Host keeps the previous status with a notice. A read that fails offers **Retry**. A page with no registered CLI offers **Turn on Claude Code (subscription)**, which switches the route on so its CLI registers and its card appears, and **Open Plugins**, which leaves Settings for the Plugins list where the subagents are installed; each appears only when the Peer can take it. The page reads again after the connection to the Host resets, and after the Host reports a plugin or model-adapter change, once it has read.

### The Claude Code (subscription) card

On **Settings → Models**, the card closes the provider list, after **DeepSeek API** and before **Add model provider**, whether or not the route is on. Its switch turns the `@deepseek-ai/dsh-llm-claude-code` bundle on and off through the Host plugin manager, the same `setBundleEnabled` call the Plugins page makes, and reads the bundle back; the route's models then appear in the model picker without a restart when the Host applies changes live. A switch that needs a restart, that a higher-priority configuration overrides, or that fails says so on the card. While the route is on, the card shows its CLI's sign-in from the `llm-claude-code` entry, never from a Claude Code subagent's: **Signed in · Subscription (plan)**; **Signed in · API key** or **Signed in · Other**, with a warning that this sign-in is not a subscription, so the route will not run, and the command to sign in again; **Not signed in**, with `claude auth login`, a **Copy** button, and the note that the command runs in a terminal on the computer where dsh runs; or **Couldn't check the sign-in** while the entry is unknown or not listed yet. **Check again** re-checks the entry, or reads the list again while the route has not registered it. While the route is off, no CLI is registered and the card shows no sign-in state, but it still shows `claude auth login` with **Copy**, so the user can sign in first. A last line sends an Anthropic API key to **Add model provider**, which bills the API account instead. The card exists only for a Peer that may call `pluginManager/setBundleEnabled` and `agentAccounts/list`, which the owner always may; it says when the installation does not ship the route, and disables a switch the installation manages.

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

The Host half is an empty `apply`, present only so the package holds a Loader row the client module system serves the browser half for. The browser half registers the `settings.agentAccounts` dictionaries, and inside `ctx.inject(['remote:agentAccounts'])` builds one `AgentAccountsController` over the Remote's `list` and `refresh` and one `ClaudeCodeRouteController`. The controller shares one list read between concurrent loads, runs at most one re-check per CLI, and drops answers that arrive after a connection reset or after the plugin unloads by comparing a generation it advances on both; after the unload it calls the Host no more; a read started after `plugin-manager/changed` or `llm/adapters-updated` supersedes one already running, whose answer may predate the plugin that registered a CLI. The route controller attaches to the `pluginManager` Remote inside `ctx.inject(['remote:pluginManager'])` and `whenAccess('pluginManager/setBundleEnabled')`, reads only the route's bundle through `listBundles`, writes it through `setBundleEnabled`, and reads it back, keeping the switch disabled until the latest read settles; a call that throws counts as one the Host refused, so the switch never stays busy; it detaches, reads `unavailable`, and drops late answers when access or the Remote goes away. The card registers into `settings.models.account-routes` with id `claude-code` while the route controller is attached and the Peer may list the CLIs. **Open Plugins** reaches `ctx.pluginNavigation`, which the page tracks with its own `ctx.inject(['pluginNavigation'])`. The page registers into `settings.section` with id `agent-accounts` and order 30 through `ctx.remoteAccess.whenAccess('agentAccounts/list')`. `AgentAccountsSection` reads the controller's store through the injected Hook and maps each closed status union to its dot, label, method, and guidance. The first read renders a list skeleton marked busy for assistive technology, and a product that several subagent providers register is titled with each provider id.

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Dictionaries, the access gates, the rereads after Host changes, and the `settings.section` and `settings.models.account-routes` registrations |
| [`src/client/agent-accounts-controller.ts`](src/client/agent-accounts-controller.ts) | The page state, the shared list read, and per-CLI re-checks |
| [`src/client/AgentAccountsSection.tsx`](src/client/AgentAccountsSection.tsx) | The page, its cards, and its empty state |
| [`src/client/claude-code-route-controller.ts`](src/client/claude-code-route-controller.ts) | The route bundle's read, switch, and outcome through the plugin manager |
| [`src/client/ClaudeCodeRouteCard.tsx`](src/client/ClaudeCodeRouteCard.tsx) | The Claude Code (subscription) card on the Models page |
| [`src/client/AccountParts.tsx`](src/client/AccountParts.tsx) | The method and outcome words, what the route's status shows, and the sign-in command with its copy button, shared by the page and the card |
| [`src/client/locales.ts`](src/client/locales.ts) | Copy in eight languages |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Agent accounts](../../subagent/agent-accounts/README.md) — the Host Service and Remote the page reads.
- [ui-settings](../ui-settings/README.md) — the settings shell and the `settings.section` slot the page registers into.
- [ui-settings-models](../ui-settings-models/README.md) — the Models page and the `settings.models.account-routes` slot the card registers into.
- [Claude Code model route](../../llm/llm-claude-code/README.md) — the bundle the card switches and the CLI it registers.
- [Plugin manager](../ui-plugin-manager/README.md) — the Plugins page, whose `setBundleEnabled` call the card's switch also makes.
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
- **No live updates** — a sign-in made in a terminal appears on the next read: reopening the page, **Check again**, **Retry**, a connection reset, or a plugin or model-adapter change on the Host.
- **No terminal launch** — the card shows and copies `claude auth login` but cannot open a terminal with it typed in: Settings has no Session whose terminal it could open, and no terminal API types a command without running it.
- **One route** — the Models card names the Claude Code bundle and its `llm-claude-code` entry; another subscription route needs its own registrant in `settings.models.account-routes`.
- **Plan names stay verbatim** — the plan is the vendor's own name, such as `max`, and is not translated.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
