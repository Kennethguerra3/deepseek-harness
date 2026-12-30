---
description: "让 dsh 所在电脑保持唤醒的平台后端：Windows 使用 Win32 电源请求，macOS 使用 caffeinate，Linux 使用 systemd-inhibit。"
kind: "package-reference"
---

# @deepseek-ai/dsh-power-inhibit-native

[English](README.md) | 中文

## 概述

让[睡眠保持](../power-inhibit/README.zh.md)真正保持电脑唤醒。Windows 上持有一个 system-required 电源请求；macOS 上运行 `caffeinate`；Linux 上运行 `systemd-inhibit`。每个保持在释放时结束，dsh 退出时也会结束，因此崩溃不会让电脑一直唤醒。缺少辅助程序时，保持报告为不支持，而不会让会话失败。其他操作系统没有后端。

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

在 [`dsh-power-inhibit`](../power-inhibit/README.zh.md) 之后挂载本插件；它为所在电脑注册后端。base bundle 同时挂载两者。

### 何时选择

需要睡眠保持在 Windows、macOS 或 Linux 上生效时选择本包。不挂载时，设置仍然可见但不起作用；保持报告 `unsupported`。

### 最小配置

```yaml
- id: power-inhibit-native
  name: '@deepseek-ai/dsh-power-inhibit-native'
```

本插件没有配置字段。

### 各平台的做法

| 平台 | 保持方式 | dsh 退出时结束的原因 |
|---|---|---|
| Windows | `PowerCreateRequest` 和 `PowerSetRequest(PowerRequestSystemRequired)`，原因为 `dsh: a session is running` | Windows 随进程关闭请求句柄 |
| macOS | `/usr/bin/caffeinate -i -s -w <dsh pid>` | `caffeinate` 等待 dsh 进程 |
| Linux | `systemd-inhibit --what=sleep --who=dsh --why='dsh: a session is running' --mode=block cat` | `cat` 读取来自 dsh 的管道，管道关闭时退出 |

### 可观察的失败

辅助程序未安装（`ENOENT`，或 `PATH` 的绝对路径文件夹中都没有 `systemd-inhibit`）或无法绑定 Windows 电源请求时，状态变为 `unsupported`。其他启动失败或 Windows 拒绝请求时，状态变为 `failed`。保持期间辅助程序退出时，会报告退出码或信号，状态变为 `failed`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

插件根据 `process.platform` 选择一个后端，并以 effect 形式通过 `registerBackend` 注册，因此卸载插件会释放已取得的保持。Windows 后端通过 Koffi 调用 [`dsh-win32-process`](../../subprocess/win32-process/README.zh.md) 的电源请求辅助函数。命令后端在本机用 Node `spawn` 启动辅助程序，而不是通过 `ctx.subprocess`，因为该服务可能在另一台机器上运行命令。它按绝对路径启动辅助程序，并以根文件夹作为工作文件夹：`caffeinate` 取自 `/usr/bin`，`systemd-inhibit` 取自 dsh 的 `PATH` 中第一个含有同名可执行文件的绝对路径文件夹。`PATH` 中的空条目和相对条目会被跳过，因为它们指向 dsh 运行所在的文件夹，而该文件夹可能是不受信任的工作区。释放时结束辅助程序并等待其退出。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 注册本机后端的插件入口 |
| [`src/platform.ts`](src/platform.ts) | 平台选择与后端注册 |
| [`src/command.ts`](src/command.ts) | 辅助命令与辅助进程后端 |
| [`src/win32.ts`](src/win32.ts) | Windows 电源请求后端 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [睡眠保持](../power-inhibit/README.zh.md)——何时需要保持，以及各状态的含义。
- [Win32 进程原语](../../subprocess/win32-process/README.zh.md)——电源请求调用及其 ABI 检查。
- [设置开关](../../client/ui-settings-power/README.zh.md)——用户在哪里打开保持。

-----

<a id="model-experience"></a>
## 模型体验

无；后端只调用操作系统电源功能，不贡献模型上下文、工具或会话事件。

#### KV Cache 影响

无；本包不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

以下限制来自操作系统功能，属于当前包的约束。

- **用户要求睡眠时 Windows 仍会睡眠**——system-required 请求阻止的是无操作后的睡眠，而不是睡眠命令、电源按钮或合上盖子。
- **`caffeinate -s` 只在接通电源时生效**——使用电池时 macOS 仍可能让系统睡眠；`-i` 仍会阻止空闲睡眠。
- **Linux 需要 systemd-logind**——`PATH` 的绝对路径文件夹中没有 `systemd-inhibit` 时，保持为 `unsupported`。
- **没有 Electron 电源阻止器**——桌面应用依赖 Host 后端而不是 `powerSaveBlocker`，因此每台电脑只有一个保持。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
