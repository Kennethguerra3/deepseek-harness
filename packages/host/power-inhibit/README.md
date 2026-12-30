---
description: "Keep the computer where dsh runs from sleeping on its own while a session runs, with a live on/off setting that is off by default."
kind: "package-reference"
---

# @deepseek-ai/dsh-power-inhibit

English | [中文](README.zh.md)

## Summary

Keep the computer where dsh runs from going to sleep on its own while a session is running, so unattended work can finish. A running subagent counts; a session that waits for your answer does not. The hold starts with the first running session and ends when every session is idle. It is off by default: turn on **Keep the computer awake** in **Settings → General**, or set `enabled: true`. The screen can still turn off. A platform backend such as [`dsh-power-inhibit-native`](../power-inhibit-native/README.md) does the holding.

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

Mount this service together with one platform backend. The base bundle mounts both, with the hold off.

### When to choose it

Turn the hold on when sessions run unattended on a computer that sleeps after a period of inactivity, such as a laptop left alone while an agent works. Leave it off when the operating system's power policy must decide, or on a server that never sleeps. Keeping a laptop awake uses more battery.

### Minimal configuration

```yaml
- id: power-inhibit
  name: '@deepseek-ai/dsh-power-inhibit'
  config:
    enabled: true
- id: power-inhibit-native
  name: '@deepseek-ai/dsh-power-inhibit-native'
```

`enabled` is a live field: changing it takes or releases the hold without restarting the plugin. The settings switch edits the entry whose `id` is `power-inhibit`. The generated [configuration catalog](../../../docs/config-catalog.md) lists every accepted field and default.

### What the states mean

| State | Meaning |
|---|---|
| `disabled` | The setting is off; no hold is taken. |
| `unsupported` | No backend is mounted, or the backend cannot prevent sleep on this computer. |
| `idle` | The setting is on and no session is running. |
| `active` | The computer is being kept awake. |
| `failed` | The backend could not take the hold, or the hold ended on its own. |

### Observable failures

A failure never stops a session. The Host log records a warning with the backend's error, and the state becomes `failed`. The service tries again when a session starts running after every session was idle, or after the setting is turned off and on. A failed release is logged; the backend's own cleanup ends the hold when dsh exits.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The service follows every agent through the agent status, pause, and disposal events, so subagents count like top-level sessions. An agent is busy while it runs and no person-facing pause, such as an approval or a question, is open. One serialized loop compares what is wanted with what is held and takes or releases at most one hold per step, so a setting change, a backend change, and agent events cannot race. A backend registers with `registerBackend` and reports a hold that ended on its own; a backend that reports `POWER_INHIBIT_UNSUPPORTED` makes the state `unsupported` without a warning.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The `powerInhibit` service: agent tracking, the hold loop, and the `power-inhibit/state` event |
| [`src/types.ts`](src/types.ts) | Backend, lock, and state types |
| [`src/errors.ts`](src/errors.ts) | Error codes of the hold |
| [`src/reason.ts`](src/reason.ts) | Text the operating system may show for the hold |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Platform backends](../power-inhibit-native/README.md) — Windows power requests, `caffeinate`, and `systemd-inhibit`.
- [Settings switch](../../client/ui-settings-power/README.md) — the General settings row and its state line.
- [Win32 process primitives](../../subprocess/win32-process/README.md) — the power-request calls the Windows backend uses.
- [Settings forms](../../client/ui-settings/README.md) — how live fields are written from the browser.

-----

<a id="model-experience"></a>
## Model Experience

None, as the sleep hold only follows agent activity and contributes no model context, tools, or Session events.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe what the hold covers. They are current package constraints.

- **Only the Host computer** — the hold keeps awake the computer where dsh runs, not the computer of a remote browser.
- **One backend at a time** — a second backend registration is refused with `POWER_INHIBIT_BACKEND_DUPLICATE`.
- **No retry within one run** — after `failed`, the service does not try again until every session was idle or the setting was turned off and on.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
