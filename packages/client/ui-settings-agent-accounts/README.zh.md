---
description: "dsh Web 设置中的智能体账号页：子智能体提供方注册的每个智能体 CLI 各占一张只读卡片，显示登录状态、登录方式和用于登录的终端命令。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-agent-accounts

[English](README.md) | 中文

## 概述

打开**设置**并选择**智能体账号**，即可查看 dsh 子智能体背后的 Claude Code 和 Codex CLI 是否已登录、以何种方式登录：订阅（CLI 报告套餐名时一并显示）或 API 密钥。未登录的 CLI 会显示要在终端运行的命令。页面只读取和重新检查，从不让 CLI 登录或退出。Host 提供 [`@deepseek-ai/dsh-agent-accounts`](../../subagent/agent-accounts/README.zh.md) 的 `agentAccounts` Remote，且当前 Peer 可以列出它时页面才存在；所有者始终可以。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

页面打开时读取每个已注册的 CLI，等待期间显示占位卡片。每张卡片显示产品名、状态（**已登录**、**未登录**或**状态未知**）、登录方式和一行说明：API 密钥登录提示运行计入厂商的 API 账户，未登录的 CLI 显示其登录命令（例如 `claude auth login`）并提示登录前运行可能会失败、命令要在运行 dsh 的计算机上执行，状态未知时提示子智能体仍可启动。提供方的运行环境移动了 CLI 的配置文件夹时，卡片会说明这一点并写出变量名（例如 `CLAUDE_CONFIG_DIR`），让用户在该变量取值相同的终端中登录；Host 只发送变量名及其是否已设置，从不发送文件夹路径。两个提供方注册同一个 CLI 时，每个标题都会加上提供方 id（例如 **Claude Code（claude-work）**），卡片的无障碍名称和**再次检查**标签也是如此。**再次检查**会绕过 Host 缓存的状态，重新运行一个 CLI 的状态命令；运行期间卡片显示**正在检查…**，未能到达 Host 的检查保留之前的状态并显示提示。读取失败时提供**重试**，没有已注册 CLI 的页面会提示启用 Claude Code 或 Codex 子智能体。读取过一次之后，与 Host 的连接重置时页面会再次读取。

[web-app 组合包](../../bundle/web-app/cordis.patch.yml)加载此页面：

```yaml
- id: ui-settings-agent-accounts
  name: '@deepseek-ai/dsh-client-ui-settings-agent-accounts'
```

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

Host 半部是一个空的 `apply`，只为让此包拥有一个 Loader 行，客户端模块系统据此提供浏览器半部。浏览器半部注册 `settings.agentAccounts` 词典，并在 `ctx.inject(['remote:agentAccounts'])` 中基于 Remote 的 `list` 和 `refresh` 创建一个 `AgentAccountsController`。控制器让并发加载共享一次列表读取，每个 CLI 同时至多运行一次重新检查，并通过一个在连接重置和插件卸载时都会推进的代号，丢弃此后到达的结果。页面通过 `ctx.remoteAccess.whenAccess('agentAccounts/list')` 以 id `agent-accounts`、顺序 30 注册到 `settings.section`。`AgentAccountsSection` 通过注入的 Hook 读取控制器的 store，并把每个封闭的状态联合映射为对应的圆点、标签、方式和说明。首次读取渲染一个对辅助技术标记为忙碌的列表骨架，出现在多张卡片上的产品以各自的提供方 id 作标题。

| 文件 | 作用 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | 词典、访问门控、连接重置后的重新读取，以及 `settings.section` 注册 |
| [`src/client/agent-accounts-controller.ts`](src/client/agent-accounts-controller.ts) | 页面状态、共享的列表读取和逐个 CLI 的重新检查 |
| [`src/client/AgentAccountsSection.tsx`](src/client/AgentAccountsSection.tsx) | 页面及其卡片 |
| [`src/client/locales.ts`](src/client/locales.ts) | 八种语言的文案 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [智能体账号](../../subagent/agent-accounts/README.zh.md)——页面读取的 Host Service 和 Remote。
- [ui-settings](../ui-settings/README.zh.md)——设置外壳，以及页面注册进的 `settings.section` 插槽。
- [Remote access](../../api/remote-access/README.zh.md)——包住注册的 Peer 访问门控。
- [Remotes](../../api/remotes/README.zh.md)——挂载 `agentAccounts` 命名空间的客户端组装。

-----

<a id="model-experience"></a>
## 模型体验

无，此包是浏览器侧的设置界面，不注册任何模型可见内容。

#### KV 缓存影响

无；此包既不组装也不发送提供方请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **只读**——页面无法让 CLI 登录或退出，只显示要在终端运行的命令。
- **没有实时更新**——在终端完成的登录会在下一次读取时出现：重新打开页面、**再次检查**、**重试**或连接重置。
- **套餐名保持原样**——套餐名是厂商自己的名称（例如 `max`），不会翻译。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
