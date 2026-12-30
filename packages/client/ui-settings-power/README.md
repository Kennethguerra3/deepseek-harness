---
description: "Turn the sleep hold on or off from General settings and see whether dsh is keeping its computer awake now."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-power

English | [中文](README.zh.md)

## Summary

Use **Keep the computer awake** in **Settings → General → Interaction and shortcuts** to stop the computer where dsh runs from sleeping while sessions run. The switch shows the accepted Host setting and saves each change at once. A line under the hint says when sleep is being prevented, when this system cannot prevent it, or when preventing it failed. The row appears only while the Host serves the [sleep hold](../../host/power-inhibit/README.md) setting; read-only clients cannot change it.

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

The Web bundle mounts this companion. Its switch edits the `enabled` field of the `power-inhibit` entry through the shared configuration form. While a save runs, the switch is disabled. A refused or failed save keeps the accepted value and shows **Couldn't save the setting. Try again.** under the hint. See the [sleep hold](../../host/power-inhibit/README.md#use-this-package) for what each state means.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

The package has a Host half and a browser half. The Host half is the `powerInhibitUi` Remote, which streams the current hold state and each change. The browser half mounts that Remote and contributes a `settings.general.group.interaction.item` row at order 30 while `power-inhibit` is served. The row opens the state stream only while it is on screen and opens a new one after a connection reset. The shared form owns persistence and reconnect synchronization.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host Remote that streams the hold state |
| [`src/client/mount.ts`](src/client/mount.ts) | Remote mount, row registration, and the switch write |
| [`src/client/power-state.ts`](src/client/power-state.ts) | State stream shared by the readers of the row |
| [`src/client/PowerRow.tsx`](src/client/PowerRow.tsx) | The row, its state line, and its save error |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Sleep hold](../../host/power-inhibit/README.md) — when the computer is kept awake and what each state means.
- [Platform backends](../../host/power-inhibit-native/README.md) — how each operating system holds the computer awake.
- [Settings forms](../ui-settings/README.md) — accepted Host values and ordered writes.
- [Web Client](../../../docs/subsystems/web-client.md) — plugin composition and settings placement.

<a id="model-experience"></a>
## Model Experience

None, as this browser preference contributes no model-visible content.

#### KV Cache effect

None; the setting controls the computer's sleep, outside model input.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The row is unavailable when the Host does not serve the `power-inhibit` entry under that exact `id`.
- After the state stream ends, the state line stays empty until the row is shown again or the connection resets.

<a id="dev-note"></a>
### Dev Note

None.
