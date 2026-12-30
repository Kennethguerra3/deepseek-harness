---
description: "The Agent accounts page in dsh web Settings: one read-only card per agent CLI that a subagent provider, a model route, or the catalog of known agent CLIs registered, with its sign-in state, method, and the terminal command that signs it in; and the Subscriptions section on the Models page, with a card per catalog CLI and the switches that turn its uses on."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-agent-accounts

English | [中文](README.zh.md)

## Summary

Open **Settings** and select **Agent accounts** to see whether the agent CLIs that dsh runs or knows are installed and signed in, and how. A CLI that is not signed in shows the command to run in a terminal; the page never signs a CLI in or out. On **Settings → Models**, the **Subscriptions** section gives each catalog CLI a card with its sign-in and a switch for each use, as a model or as a subagent. Both need the Host's `agentAccounts` Remote from [`@deepseek-ai/dsh-agent-accounts`](../../subagent/agent-accounts/README.md); the switches are the owner's.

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

The page reads every registered CLI when it opens and shows placeholder cards while it waits. Each card shows the product, a state (**Signed in**, **Not signed in**, **Not installed**, **Installed, sign-in can't be checked**, or **Status unknown**), the sign-in method, and one line of guidance: an API key sign-in notes that runs bill the vendor's API account, a CLI that is not signed in shows its sign-in command, such as `claude auth login`, and notes that runs may fail until the user signs in and that the command runs on the computer where dsh runs, a CLI that is not installed says so instead of naming a sign-in command, a CLI whose sign-in can't be checked shows the command to use if a run asks for a sign-in, and an unknown state notes that runs still start. When the provider's run environment moves the CLI's configuration folder, the card says so and names the variable, such as `CLAUDE_CONFIG_DIR`, so the user signs in from a terminal where it has the same value; the Host sends only the variable's name and whether it is set, never the folder. A CLI that the catalog lists while no plugin runs it shows its state with guidance that names no use, and the note **Off. Turn it on in Models, under Subscriptions.** The Claude Code model route's entry is titled **Claude Code (subscription)** and carries the states and guidance of its Claude Code card on the Models page, described below, instead of the subagent guidance. Another model route, such as Codex's or Copilot's, registers its CLI under its row's id, such as `llm-codex`; while it runs, that entry takes the catalog's place, without the **Off** note, and its guidance names no use, like the catalog's. Such a route runs only on a subscription, so an API-key or other sign-in on its entry shows a warning that the route won't run and its sign-in command, instead of the note on API billing. When two subagent providers register the same CLI, each title adds the provider id, such as **Claude Code (claude-work)**, and so do the card's accessible name and its **Check again** label. **Check again** runs one CLI's status command again, bypassing the Host's cached status; while it runs the card shows **Checking…**, and a check that does not reach the Host keeps the previous status with a notice. A read that fails offers **Retry**. A page with no registered CLI offers **Turn on Claude Code (subscription)**, which switches the route on so its CLI registers and its card appears, and **Open Plugins**, which leaves Settings for the Plugins list where the subagents are installed; each appears only when the Peer can take it. The page reads again after the connection to the Host resets, and after the Host reports a plugin or model-adapter change, once it has read.

### The Subscriptions section

On **Settings → Models**, the section closes the provider list, after **DeepSeek API** and before **Add model provider**, with its own heading and one card per agent CLI, in the catalog's order, whether or not any use is on. Claude Code always has a card, so its model route's switch stays while the list cannot be read or names no Claude Code use. Each card has three parts.

- **State line.** One line says whether the CLI is installed and signed in: **Installed · Signed in · Subscription (max)**, **Installed · Not signed in**, **Installed · Sign-in can't be checked**, **Not installed**, or **Status unknown**, followed by its guidance and, where a sign-in is needed, the command with a **Copy** button. **Check again** re-checks the CLI. While the catalog stands for a CLI that only on-demand bundles run, such as Codex, and finds none on `PATH`, the card notes that installing its model route or its subagent also installs the copy dsh uses; once one of those bundles is installed but every use is still off, it notes instead that dsh checks that copy once a use below is on. While a route or a subagent runs the CLI, the card shows the sign-in of the copy that it runs.
- **Usage limit.** Below the state line of an installed CLI, one line shows what the CLI last reported about its subscription's limit: the window closest to the limit, with its period, the share used, **Limit reached** or **Close to the limit**, and the renewal time, then when it was reported, such as **5-hour window · 40% used · Renews Jan 2, 08:00 AM**. Claude Code reports only with the requests of its model route, so the line reads **Shown after the first message that uses this CLI as a model.** until one has run. While Antigravity is signed in, its line has an **Update** button that runs `agy usage`; nothing runs it on its own. Otherwise the line reads **Can be checked once the CLI is signed in.** and hides an earlier report, which may belong to another account. A CLI without a source reads **This CLI doesn't report its usage limit.**
- **Use as a model.** On the Claude Code card the switch turns the `@deepseek-ai/dsh-llm-claude-code` bundle on and off. The card shows the route's sign-in from the `llm-claude-code` entry, never from a Claude Code subagent's: an API-key or other sign-in is flagged as not a subscription, so the route will not run, and **Couldn't check the sign-in** stands while the entry is unknown or not listed yet. While the route is off and unlisted, the card still shows `claude auth login` with **Copy**, so the user can sign in first. A last line sends an Anthropic API key to **Add model provider**, which bills the API account instead. A CLI that the catalog gives a model route gets the same row with its own switch: for Copilot, Grok, Droid, and OpenCode it turns `@deepseek-ai/dsh-llm-agent-cli` on and then that CLI's row, and turning it off turns off only that row. On the Codex card it turns `@deepseek-ai/dsh-llm-codex` on and then its `llm-codex` row; the row says that Codex answers inside its read-only sandbox, which can read the workspace and run commands but is set to block file changes. Where a product's model route has registered its CLI, the card shows that route's entry even when a subagent of the same product registered first, with the warning above for a sign-in other than a subscription. While the installation does not hold that on-demand bundle, the row shows **Install in Plugins** and says that dsh does not include this model route yet. The Antigravity card says it runs only as a subagent, because its terms do not allow using it as a model for another app.
- **Use as a subagent.** The switch turns the subagent's bundle on. For Copilot, Grok, Droid, and OpenCode, which share `@deepseek-ai/dsh-subagent-acp-agents`, it turns the bundle on and then that CLI's row; turning one off turns off only its row. An on-demand subagent the installation does not hold yet, such as Codex's, shows **Install in Plugins** instead of a switch, which closes Settings and opens that bundle in Plugins, where it is downloaded and installed.

Every switch goes through the Host plugin manager, with the same `setBundleEnabled` and `setPluginEnabled` calls the Plugins page makes, and reads the uses back. A use then runs without a restart when the Host applies changes live. A switch that needs a restart, that a higher-priority configuration overrides, or that fails says so under its row. A bundle that applies only at the next start asks the user to restart and turn the CLI on again, because its row exists only once the bundle runs. One switch runs at a time. The section exists only for a Peer that may call `pluginManager/setBundleEnabled` and `agentAccounts/list`, which the owner always may. It says when the installation does not include a use, and disables a switch the installation manages.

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

The Host half is an empty `apply`, present only so the package holds a Loader row the client module system serves the browser half for. The browser half registers the `settings.agentAccounts` dictionaries, and inside `ctx.inject(['remote:agentAccounts'])` builds one `AgentAccountsController` over the Remote's `list` and `refresh` and one `ActivationsController`. The accounts controller shares one list read between concurrent loads, runs at most one re-check per CLI, and drops answers that arrive after a connection reset or after the plugin unloads by comparing a generation it advances on both; after the unload it calls the Host no more; a read started after `plugin-manager/changed` or `llm/adapters-updated` supersedes one already running, whose answer may predate the plugin that registered a CLI. The activations controller starts with the Claude Code route and tracks each use that a list read names in an entry's `activations`, reading again when a new one appears. It attaches to the `pluginManager` Remote inside `ctx.inject(['remote:pluginManager'])` and `whenAccess('pluginManager/setBundleEnabled')`, reads every tracked bundle in one `listBundles` call, and calls `listPlugins` only when a tracked row has a Loader entry. A switch without a row calls `setBundleEnabled`. A switch with a row reads its bundle, selects it first when turning on, reads it again for the row's entry, and then calls `setPluginEnabled`, checking between steps that the manager is still attached. Each switch ends with a read of every use and keeps the switches disabled until the latest read settles. A call that throws counts as one the Host refused, so a switch never stays busy. The controller detaches, reads `unavailable`, and drops late answers when access or the Remote goes away. The section registers into `settings.models.account-routes` with id `subscriptions` while the activations controller is attached and the Peer may list the CLIs; it groups the listed entries that carry uses by product, and the route's own entry gives the Claude Code card its sign-in. **Open Plugins** and **Install in Plugins** reach `ctx.pluginNavigation`, which the page tracks with its own `ctx.inject(['pluginNavigation'])`. The section receives no `close`, so **Install in Plugins** closes the Settings dialog with `closeTopModal` first. The page registers into `settings.section` with id `agent-accounts` and order 30 through `ctx.remoteAccess.whenAccess('agentAccounts/list')`. `AgentAccountsSection` reads the controller's store through the injected Hook and maps each closed status union to its dot, label, method, and guidance. The first read renders a list skeleton marked busy for assistive technology, and a product that several subagent providers register is titled with each provider id.

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Dictionaries, the access gates, the rereads after Host changes, and the `settings.section` and `settings.models.account-routes` registrations |
| [`src/client/agent-accounts-controller.ts`](src/client/agent-accounts-controller.ts) | The page state, the shared list read, and per-CLI re-checks and usage limit checks |
| [`src/client/AgentAccountsSection.tsx`](src/client/AgentAccountsSection.tsx) | The page, its cards, and its empty state |
| [`src/client/activation-controller.ts`](src/client/activation-controller.ts) | The uses' read, each switch of a bundle or a row, and its outcome through the plugin manager |
| [`src/client/SubscriptionsSection.tsx`](src/client/SubscriptionsSection.tsx) | The Subscriptions section and its cards on the Models page |
| [`src/client/QuotaLine.tsx`](src/client/QuotaLine.tsx) | A card's usage limit line, the window it shows, and its **Update** button |
| [`src/client/AccountParts.tsx`](src/client/AccountParts.tsx) | The method and outcome words, what a status shows, the state line, the sign-in command with its copy button, and the loading placeholders, shared by the page and the section |
| [`src/client/locales.ts`](src/client/locales.ts) | Copy in eight languages |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Agent accounts](../../subagent/agent-accounts/README.md) — the Host Service and Remote the page reads.
- [ui-settings](../ui-settings/README.md) — the settings shell and the `settings.section` slot the page registers into.
- [ui-settings-models](../ui-settings-models/README.md) — the Models page and the `settings.models.account-routes` slot the section registers into.
- [Agent CLI catalog](../../subagent/agent-cli-catalog/README.md) — the known agent CLIs, their status checks, and the uses each entry's `activations` name.
- [Claude Code model route](../../llm/llm-claude-code/README.md) — the bundle the Claude Code model switch turns on and the CLI it registers.
- [Agent CLI model routes](../../llm/llm-agent-cli/README.md) — the shared bundle whose rows the Copilot, Grok, Droid, and OpenCode model switches turn on.
- [Codex model route](../../llm/llm-codex/README.md) — the on-demand bundle the Codex model switch turns on.
- [ACP agent subagents](../../subagent/subagent-acp-agents/README.md) — the shared bundle whose rows the Copilot, Grok, Droid, and OpenCode subagent switches turn on.
- [Plugin manager](../ui-plugin-manager/README.md) — the Plugins page, whose `setBundleEnabled` and `setPluginEnabled` calls the switches also make, and where an on-demand subagent is installed.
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
- **No terminal launch** — a card shows and copies `claude auth login` but cannot open a terminal with it typed in: Settings has no Session whose terminal it could open, and no terminal API types a command without running it.
- **Subagent-only list in the client** — the section, not the catalog, names Antigravity's bundle as subagent only.
- **Restart, then switch again** — a shared bundle that applies only at the next start leaves its row off, so the user turns the CLI on again after the restart.
- **One switch at a time** — another switch waits until the running one and the read after it settle.
- **Plan names stay verbatim** — the plan is the vendor's own name, such as `max`, and is not translated.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
