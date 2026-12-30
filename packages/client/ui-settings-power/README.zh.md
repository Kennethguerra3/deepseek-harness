---
description: "在通用设置中打开或关闭睡眠保持，并查看 dsh 当前是否正在保持其电脑唤醒。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-power

[English](README.md) | 中文

## 概述

使用**设置 → 通用 → 交互与快捷键**中的**保持电脑唤醒**开关，在会话运行时阻止 dsh 所在的电脑睡眠。开关显示 Host 已接受的设置，并立即保存每次修改。说明下方的一行文字会提示正在阻止睡眠、此系统无法阻止睡眠，或阻止睡眠失败。仅当 Host 提供[睡眠保持](../../host/power-inhibit/README.zh.md)设置时显示该项；只读客户端无法修改。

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

Web bundle 挂载本配套插件。开关通过共享配置表单修改 `power-inhibit` 条目的 `enabled` 字段。保存进行中时开关不可用。保存被拒绝或失败时保留已接受的值，并在说明下方显示**无法保存设置，请重试。**。各状态的含义见[睡眠保持](../../host/power-inhibit/README.zh.md#use-this-package)。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本包分为 Host 部分和浏览器部分。Host 部分是 `powerInhibitUi` Remote，它推送当前保持状态和每次变化。浏览器部分挂载该 Remote，并在 Host 提供 `power-inhibit` 时贡献一个顺序为 30 的 `settings.general.group.interaction.item` 行。该行仅在显示时打开状态流，连接重置后打开新的状态流。共享表单负责持久化和重连同步。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 推送保持状态的 Host Remote |
| [`src/client/mount.ts`](src/client/mount.ts) | Remote 挂载、行注册和开关写入 |
| [`src/client/power-state.ts`](src/client/power-state.ts) | 该行各读取方共享的状态流 |
| [`src/client/PowerRow.tsx`](src/client/PowerRow.tsx) | 该行、状态行及保存错误 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [睡眠保持](../../host/power-inhibit/README.zh.md)——何时保持电脑唤醒，以及各状态的含义。
- [平台后端](../../host/power-inhibit-native/README.zh.md)——各操作系统如何保持电脑唤醒。
- [设置表单](../ui-settings/README.zh.md)——Host 已接受的值与有序写入。
- [Web 客户端](../../../docs/subsystems/web-client.zh.md)——插件组合与设置位置。

<a id="model-experience"></a>
## 模型体验

无；此浏览器设置不贡献模型可见内容。

#### KV Cache 影响

无；该设置控制电脑睡眠，位于模型输入之外。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- Host 未以该 `id` 提供 `power-inhibit` 条目时，该行不可用。
- 状态流结束后，状态行保持为空，直到该行再次显示或连接重置。

<a id="dev-note"></a>
### 开发备注

无。
