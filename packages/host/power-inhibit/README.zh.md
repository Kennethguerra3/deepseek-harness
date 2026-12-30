---
description: "会话运行时阻止 dsh 所在的电脑自动睡眠，提供可实时开关的设置，默认关闭。"
kind: "package-reference"
---

# @deepseek-ai/dsh-power-inhibit

[English](README.md) | 中文

## 概述

会话运行时阻止 dsh 所在的电脑自动进入睡眠，让无人值守的工作得以完成。运行中的子代理也计入；等待你回答的会话不计入。第一个会话开始运行时取得保持，所有会话空闲时释放。默认关闭：在**设置 → 通用**中打开**保持电脑唤醒**，或设置 `enabled: true`。屏幕仍可关闭。实际保持由 [`dsh-power-inhibit-native`](../power-inhibit-native/README.zh.md) 等平台后端完成。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

将本服务与一个平台后端一起挂载。base bundle 同时挂载两者，保持默认关闭。

### 何时选择

会话在电脑无人看管时运行，而电脑会在一段时间无操作后睡眠（例如代理工作时无人使用的笔记本电脑）时，打开保持。需要由操作系统电源策略决定，或服务器从不睡眠时，保持关闭。让笔记本电脑保持唤醒会多耗电。

### 最小配置

```yaml
- id: power-inhibit
  name: '@deepseek-ai/dsh-power-inhibit'
  config:
    enabled: true
- id: power-inhibit-native
  name: '@deepseek-ai/dsh-power-inhibit-native'
```

`enabled` 是实时字段：修改后无需重启插件即可取得或释放保持。设置开关修改 `id` 为 `power-inhibit` 的条目。生成的[配置目录](../../../docs/config-catalog.zh.md)列出所有可用字段和默认值。

### 各状态含义

| 状态 | 含义 |
|---|---|
| `disabled` | 设置已关闭；不取得保持。 |
| `unsupported` | 未挂载后端，或后端无法在这台电脑上阻止睡眠。 |
| `idle` | 设置已打开，没有会话在运行。 |
| `active` | 正在保持电脑唤醒。 |
| `failed` | 后端无法取得保持，或保持自行结束。 |

### 可观察的失败

失败不会停止任何会话。Host 日志记录一条带有后端错误的警告，状态变为 `failed`。所有会话空闲后又有会话开始运行，或设置关闭后再打开时，服务会重试。释放失败会记录日志；dsh 退出时，后端自身的清理会结束保持。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

服务通过代理的状态、暂停和释放事件跟踪每个代理，因此子代理与顶层会话同样计入。代理在运行且没有面向用户的暂停（例如审批或提问）时视为忙碌。一个串行循环比较期望状态与已持有的保持，每步最多取得或释放一个保持，因此设置变化、后端变化和代理事件不会相互竞争。后端通过 `registerBackend` 注册，并报告自行结束的保持；后端报告 `POWER_INHIBIT_UNSUPPORTED` 时，状态变为 `unsupported`，不记录警告。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | `powerInhibit` 服务：代理跟踪、保持循环和 `power-inhibit/state` 事件 |
| [`src/types.ts`](src/types.ts) | 后端、锁和状态类型 |
| [`src/errors.ts`](src/errors.ts) | 保持的错误码 |
| [`src/reason.ts`](src/reason.ts) | 操作系统可能为保持显示的文本 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [平台后端](../power-inhibit-native/README.zh.md)——Windows 电源请求、`caffeinate` 和 `systemd-inhibit`。
- [设置开关](../../client/ui-settings-power/README.zh.md)——通用设置中的行及其状态行。
- [Win32 进程原语](../../subprocess/win32-process/README.zh.md)——Windows 后端使用的电源请求调用。
- [设置表单](../../client/ui-settings/README.zh.md)——浏览器如何写入实时字段。

-----

<a id="model-experience"></a>
## 模型体验

无；睡眠保持只跟踪代理活动，不贡献模型上下文、工具或会话事件。

#### KV Cache 影响

无；本包不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

以下限制说明保持覆盖的范围，属于当前包的约束。

- **仅限 Host 电脑**——保持的是运行 dsh 的电脑，而不是远程浏览器所在的电脑。
- **同一时间只有一个后端**——第二个后端注册会被拒绝，错误码为 `POWER_INHIBIT_BACKEND_DUPLICATE`。
- **同一次运行内不重试**——进入 `failed` 后，直到所有会话空闲过，或设置关闭后再打开，服务才会重试。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
