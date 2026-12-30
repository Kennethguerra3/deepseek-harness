---
description: "dsh Web 设置中的智能体账号页：子智能体提供方或模型路由注册的每个智能体 CLI 各占一张只读卡片，显示登录状态、登录方式和用于登录的终端命令；以及模型页面上的 Claude Code（订阅）卡片，带有开启该路由的开关。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-agent-accounts

[English](README.md) | 中文

## 概述

打开**设置**并选择**智能体账号**，即可查看 dsh 子智能体和模型路由背后的智能体 CLI 是否已安装并登录，以及是通过订阅（CLI 报告套餐名时一并显示）还是 API 密钥登录。未登录的 CLI 会显示要在终端运行的命令；页面从不让 CLI 登录或退出。在**设置 → 模型**中，**Claude Code（订阅）** 卡片开启和关闭该模型路由并显示其登录状态。两者都需要 Host 提供 [`@deepseek-ai/dsh-agent-accounts`](../../subagent/agent-accounts/README.zh.md) 的 `agentAccounts` Remote；开关只属于所有者。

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

页面打开时读取每个已注册的 CLI，等待期间显示占位卡片。每张卡片显示产品名、状态（**已登录**、**未登录**、**未安装**、**已安装，无法检查登录**或**状态未知**）、登录方式和一行说明：API 密钥登录提示运行计入厂商的 API 账户，未登录的 CLI 显示其登录命令（例如 `claude auth login`）并提示登录前运行可能会失败、命令要在运行 dsh 的计算机上执行，未安装的 CLI 会说明这一点而不显示登录命令，无法检查登录的 CLI 显示运行要求登录时使用的命令，状态未知时提示子智能体仍可启动。提供方的运行环境移动了 CLI 的配置文件夹时，卡片会说明这一点并写出变量名（例如 `CLAUDE_CONFIG_DIR`），让用户在该变量取值相同的终端中登录；Host 只发送变量名及其是否已设置，从不发送文件夹路径。Claude Code 模型路由的条目标题为 **Claude Code（订阅）**，显示下文所述模型页面卡片的状态和说明，而不是子智能体的说明。两个子智能体提供方注册同一个 CLI 时，每个标题都会加上提供方 id（例如 **Claude Code（claude-work）**），卡片的无障碍名称和**再次检查**标签也是如此。**再次检查**会绕过 Host 缓存的状态，重新运行一个 CLI 的状态命令；运行期间卡片显示**正在检查…**，未能到达 Host 的检查保留之前的状态并显示提示。读取失败时提供**重试**。没有已注册 CLI 的页面提供**启用 Claude Code（订阅）**（开启该路由，使其 CLI 注册并出现卡片）和**打开插件**（离开设置，前往安装子智能体的插件列表）；每个操作只在 Peer 能执行时出现。读取过一次之后，与 Host 的连接重置时，以及 Host 报告插件或模型适配器变化时，页面会再次读取。

### Claude Code（订阅）卡片

在**设置 → 模型**中，无论路由是否开启，这张卡片都位于提供方列表末尾，在 **DeepSeek API** 之后、**添加模型提供商**之前。它的开关通过 Host 插件管理器开启和关闭 `@deepseek-ai/dsh-llm-claude-code` bundle，与插件页面调用的是同一个 `setBundleEnabled`，然后读回该 bundle；Host 实时应用变更时，该路由的模型无需重启即出现在模型选择器中。需要重启、被更高优先级配置覆盖或失败的切换会在卡片上说明。路由开启时，卡片根据 `llm-claude-code` 条目（从不根据 Claude Code 子智能体的条目）显示其 CLI 的登录状态：**已登录 · 订阅（套餐）**；**已登录 · API 密钥**或**已登录 · 其他**，并警告这种登录不是订阅，因此该路由不会运行，同时显示重新登录的命令；**未登录**，显示 `claude auth login`、**复制**按钮，并说明该命令要在运行 dsh 的计算机上的终端中运行；条目状态未知或尚未列出时显示**无法检查登录状态**。**再次检查**会重新检查该条目，路由尚未注册时则重新读取列表。路由关闭时没有已注册的 CLI，卡片不显示登录状态，但仍显示 `claude auth login` 和**复制**，让用户可以先登录。最后一行把 Anthropic API 密钥引向**添加模型提供商**，那样计入 API 账户。只有可以调用 `pluginManager/setBundleEnabled` 和 `agentAccounts/list` 的 Peer 才有这张卡片，所有者始终可以；安装不含该路由时卡片会说明，由安装管理的开关会被禁用。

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

Host 半部是一个空的 `apply`，只为让此包拥有一个 Loader 行，客户端模块系统据此提供浏览器半部。浏览器半部注册 `settings.agentAccounts` 词典，并在 `ctx.inject(['remote:agentAccounts'])` 中基于 Remote 的 `list` 和 `refresh` 创建一个 `AgentAccountsController` 和一个 `ClaudeCodeRouteController`。控制器让并发加载共享一次列表读取，每个 CLI 同时至多运行一次重新检查，并通过一个在连接重置和插件卸载时都会推进的代号，丢弃此后到达的结果；卸载后不再调用 Host；在 `plugin-manager/changed` 或 `llm/adapters-updated` 之后开始的读取会取代正在运行的读取，因为后者的结果可能早于注册 CLI 的插件。路由控制器在 `ctx.inject(['remote:pluginManager'])` 和 `whenAccess('pluginManager/setBundleEnabled')` 中挂接 `pluginManager` Remote，只通过 `listBundles` 读取该路由的 bundle，通过 `setBundleEnabled` 写入并读回，在最新一次读取结束之前保持开关禁用；抛出异常的调用视同被 Host 拒绝，因此开关不会一直处于忙碌状态；访问权限或 Remote 消失时，它解除挂接、读为 `unavailable`，并丢弃迟到的结果。路由控制器已挂接且 Peer 可以列出 CLI 时，卡片以 id `claude-code` 注册到 `settings.models.account-routes`。**打开插件**使用 `ctx.pluginNavigation`，页面用自己的 `ctx.inject(['pluginNavigation'])` 跟踪它是否可用。页面通过 `ctx.remoteAccess.whenAccess('agentAccounts/list')` 以 id `agent-accounts`、顺序 30 注册到 `settings.section`。`AgentAccountsSection` 通过注入的 Hook 读取控制器的 store，并把每个封闭的状态联合映射为对应的圆点、标签、方式和说明。首次读取渲染一个对辅助技术标记为忙碌的列表骨架，由多个子智能体提供方注册的产品以各自的提供方 id 作标题。

| 文件 | 作用 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | 词典、访问门控、Host 变化后的重新读取，以及 `settings.section` 和 `settings.models.account-routes` 注册 |
| [`src/client/agent-accounts-controller.ts`](src/client/agent-accounts-controller.ts) | 页面状态、共享的列表读取和逐个 CLI 的重新检查 |
| [`src/client/AgentAccountsSection.tsx`](src/client/AgentAccountsSection.tsx) | 页面、其卡片及空状态 |
| [`src/client/claude-code-route-controller.ts`](src/client/claude-code-route-controller.ts) | 通过插件管理器读取、切换该路由 bundle 及其结果 |
| [`src/client/ClaudeCodeRouteCard.tsx`](src/client/ClaudeCodeRouteCard.tsx) | 模型页面上的 Claude Code（订阅）卡片 |
| [`src/client/AccountParts.tsx`](src/client/AccountParts.tsx) | 页面与卡片共用的方式和结果文案、路由状态的显示内容，以及带复制按钮的登录命令 |
| [`src/client/locales.ts`](src/client/locales.ts) | 八种语言的文案 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [智能体账号](../../subagent/agent-accounts/README.zh.md)——页面读取的 Host Service 和 Remote。
- [ui-settings](../ui-settings/README.zh.md)——设置外壳，以及页面注册进的 `settings.section` 插槽。
- [ui-settings-models](../ui-settings-models/README.zh.md)——模型页面，以及卡片注册进的 `settings.models.account-routes` 插槽。
- [Claude Code 模型路由](../../llm/llm-claude-code/README.zh.md)——卡片切换的 bundle 及其注册的 CLI。
- [插件管理器](../ui-plugin-manager/README.zh.md)——插件页面，卡片开关调用的也是它的 `setBundleEnabled`。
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
- **没有实时更新**——在终端完成的登录会在下一次读取时出现：重新打开页面、**再次检查**、**重试**、连接重置，或 Host 上的插件或模型适配器变化。
- **不启动终端**——卡片显示并复制 `claude auth login`，但无法打开一个已输入该命令的终端：设置页面没有可打开其终端的会话，也没有只输入而不运行命令的终端 API。
- **只有一个路由**——模型卡片指名 Claude Code bundle 及其 `llm-claude-code` 条目；其他订阅路由需要在 `settings.models.account-routes` 中有自己的注册方。
- **套餐名保持原样**——套餐名是厂商自己的名称（例如 `max`），不会翻译。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
