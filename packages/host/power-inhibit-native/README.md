---
description: "Platform backends that keep the dsh computer awake: a Win32 power request on Windows, caffeinate on macOS, and systemd-inhibit on Linux."
kind: "package-reference"
---

# @deepseek-ai/dsh-power-inhibit-native

English | [中文](README.zh.md)

## Summary

Lets the [sleep hold](../power-inhibit/README.md) actually keep the computer awake. On Windows it holds a system-required power request; on macOS it runs `caffeinate`; on Linux it runs `systemd-inhibit`. Each hold ends on release and also when dsh exits, so a crash cannot leave the computer awake. A missing helper reports the hold as unsupported instead of failing sessions. Other operating systems get no backend.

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

Mount this plugin after [`dsh-power-inhibit`](../power-inhibit/README.md); it registers the backend of the computer it runs on. The base bundle mounts both.

### When to choose it

Choose it whenever the sleep hold should work on Windows, macOS, or Linux. Leave it out to keep the setting visible but inert; the hold then reports `unsupported`.

### Minimal configuration

```yaml
- id: power-inhibit-native
  name: '@deepseek-ai/dsh-power-inhibit-native'
```

The plugin has no configuration fields.

### What each platform does

| Platform | Hold | Ends when dsh exits because |
|---|---|---|
| Windows | `PowerCreateRequest` and `PowerSetRequest(PowerRequestSystemRequired)` with the reason `dsh: a session is running` | Windows closes the request handle with the process |
| macOS | `/usr/bin/caffeinate -i -s -w <dsh pid>` | `caffeinate` waits for the dsh process |
| Linux | `systemd-inhibit --what=sleep --who=dsh --why='dsh: a session is running' --mode=block cat` | `cat` reads a pipe from dsh and exits when it closes |

### Observable failures

A helper that is not installed (`ENOENT`, or no `systemd-inhibit` in an absolute folder of `PATH`) or Windows power requests that cannot be bound make the state `unsupported`. Another start failure, or a refused Windows request, makes the state `failed`. A helper that exits while the hold is taken reports the exit code or signal, and the state becomes `failed`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin picks one backend from `process.platform` and registers it with `registerBackend` as an effect, so unloading the plugin releases a taken hold. The Windows backend calls the power-request helpers of [`dsh-win32-process`](../../subprocess/win32-process/README.md) through Koffi. The command backend starts its helper with Node `spawn` on this computer, not through `ctx.subprocess`, because that service can run commands on another machine. It starts the helper by absolute path with the root folder as working folder: `caffeinate` from `/usr/bin`, and `systemd-inhibit` from the first absolute folder of dsh's `PATH` that holds an executable file of that name. Empty and relative `PATH` entries are skipped, because they name the folder dsh runs in, which can be an untrusted workspace. Release kills the helper and waits for its exit.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry that registers this computer's backend |
| [`src/platform.ts`](src/platform.ts) | Platform choice and backend registration |
| [`src/command.ts`](src/command.ts) | Helper commands and the helper-process backend |
| [`src/win32.ts`](src/win32.ts) | Windows power-request backend |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Sleep hold](../power-inhibit/README.md) — when a hold is wanted and what each state means.
- [Win32 process primitives](../../subprocess/win32-process/README.md) — the power-request calls and their ABI checks.
- [Settings switch](../../client/ui-settings-power/README.md) — where the person turns the hold on.

-----

<a id="model-experience"></a>
## Model Experience

None, as the backends only call operating-system power facilities and contribute no model context, tools, or Session events.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits come from the operating-system facilities. They are current package constraints.

- **Windows still sleeps when the person asks** — a system-required request prevents sleep after inactivity, not a sleep command, the power button, or a closed lid.
- **`caffeinate -s` applies on AC power only** — on battery, macOS can still sleep the system; `-i` still prevents idle sleep.
- **Linux needs systemd-logind** — without `systemd-inhibit` in an absolute folder of `PATH`, the hold is `unsupported`.
- **No Electron power blocker** — the Desktop app relies on the Host backend instead of `powerSaveBlocker`, so one hold exists per computer.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
