---
description: "dsh Web 设置中的智能体账号页：子智能体提供方、模型路由或已知智能体 CLI 目录注册的每个智能体 CLI 各占一张只读卡片，显示登录状态、登录方式和用于登录的终端命令；以及模型页面上的订阅区块，目录中的每个 CLI 各占一张卡片，带有开启其各项用途的开关。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-agent-accounts

[English](README.md) | 中文

## 概述

打开**设置**并选择**智能体账号**，即可查看 dsh 运行或已知的智能体 CLI 是否已安装并登录，以及登录方式。未登录的 CLI 会显示要在终端运行的命令；页面从不让 CLI 登录或退出。在**设置 → 模型**中，**订阅**区块为目录中的每个 CLI 各显示一张卡片，带有其登录状态和每项用途（用作模型或用作子智能体）的开关。两者都需要 Host 提供 [`@deepseek-ai/dsh-agent-accounts`](../../subagent/agent-accounts/README.zh.md) 的 `agentAccounts` Remote；开关只属于所有者。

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

页面打开时读取每个已注册的 CLI，等待期间显示占位卡片。每张卡片显示产品名、状态（**已登录**、**未登录**、**未安装**、**已安装，无法检查登录**或**状态未知**）、登录方式和一行说明：API 密钥登录提示运行计入厂商的 API 账户，未登录的 CLI 显示其登录命令（例如 `claude auth login`）并提示登录前运行可能会失败、命令要在运行 dsh 的计算机上执行，未安装的 CLI 会说明这一点而不显示登录命令，无法检查登录的 CLI 显示运行要求登录时使用的命令，状态未知时提示子智能体仍可启动。提供方的运行环境移动了 CLI 的配置文件夹时，卡片会说明这一点并写出变量名（例如 `CLAUDE_CONFIG_DIR`），让用户在该变量取值相同的终端中登录；Host 只发送变量名及其是否已设置，从不发送文件夹路径。目录列出但没有插件运行的 CLI 显示其状态，说明中不提任何用途，并附注**未启用。请在“模型”页的“订阅”中启用。** Claude Code 模型路由的条目标题为 **Claude Code（订阅）**，显示下文所述模型页面上 Claude Code 卡片的状态和说明，而不是子智能体的说明。其他模型路由（例如 Codex 或 Copilot 的路由）以其行的 id（例如 `llm-codex`）注册它们的 CLI；路由运行期间，该条目取代目录的条目，不带**未启用**附注，其说明也和目录的条目一样不提任何用途。这样的路由只在订阅下运行，因此它的条目若是用 API key 或其他方式登录，会显示路由不会运行的警告和它的登录命令，而不是关于 API 计费的说明。两个子智能体提供方注册同一个 CLI 时，每个标题都会加上提供方 id（例如 **Claude Code（claude-work）**），卡片的无障碍名称和**再次检查**标签也是如此。**再次检查**会绕过 Host 缓存的状态，重新运行一个 CLI 的状态命令；运行期间卡片显示**正在检查…**，未能到达 Host 的检查保留之前的状态并显示提示。读取失败时提供**重试**。没有已注册 CLI 的页面提供**启用 Claude Code（订阅）**（开启该路由，使其 CLI 注册并出现卡片）和**打开插件**（离开设置，前往安装子智能体的插件列表）；每个操作只在 Peer 能执行时出现。读取过一次之后，与 Host 的连接重置时，以及 Host 报告插件或模型适配器变化时，页面会再次读取。

### 订阅区块

在**设置 → 模型**中，无论是否有用途开启，这个区块都位于提供方列表末尾，在 **DeepSeek API** 之后、**添加模型提供商**之前，带有自己的标题，并按目录顺序为每个智能体 CLI 显示一张卡片。Claude Code 始终有卡片，因此列表无法读取或未列出任何 Claude Code 用途时，其模型路由的开关仍然保留。每张卡片分三部分。

- **状态行。** 一行说明 CLI 是否已安装并登录：**已安装 · 已登录 · 订阅（max）**、**已安装 · 未登录**、**已安装 · 无法检查登录**、**未安装**或**状态未知**，后面是说明，需要登录时还有命令和**复制**按钮。**再次检查**会重新检查该 CLI。目录代表只由按需 bundle 运行的 CLI（例如 Codex）且在 `PATH` 上找不到它时，卡片会提示：安装它的模型路由或子智能体时，也会安装 dsh 使用的副本；其中某个 bundle 已安装但所有用途仍然关闭时，卡片改为提示：下方某个用途打开后，dsh 会检查该副本。路由或子智能体运行该 CLI 期间，卡片显示它所运行副本的登录状态。
- **用量额度。** 已安装 CLI 的状态行下方有一行，显示该 CLI 最近一次报告的订阅额度：最接近上限的窗口，包括其周期、已用比例、**额度已用完**或**接近上限**以及重置时间，随后是报告时间，例如 **5 小时窗口 · 已用 40% · 1月2日 08:00 重置**。Claude Code 只随其模型路由的请求报告额度，因此在请求运行之前，该行显示**将此 CLI 用作模型并发送第一条消息后显示。**。Antigravity 已登录时，这一行有**更新**按钮，用于运行 `agy usage`；不会自动运行。未登录时该行显示**CLI 登录后才能查询。**，并隐藏之前的报告，因为它可能属于另一个账号。没有来源的 CLI 显示**此 CLI 不提供用量额度。**
- **用作模型。** Claude Code 卡片上的开关开启和关闭 `@deepseek-ai/dsh-llm-claude-code` bundle。卡片根据 `llm-claude-code` 条目（从不根据 Claude Code 子智能体的条目）显示该路由的登录状态：API 密钥或其他方式的登录会被标为不是订阅，因此该路由不会运行；条目状态未知或尚未列出时显示**无法检查登录状态**。路由关闭且未列出时，卡片仍显示 `claude auth login` 和**复制**，让用户可以先登录。最后一行把 Anthropic API 密钥引向**添加模型提供商**，那样计入 API 账户。目录为某个 CLI 提供模型路由时，该 CLI 的卡片会出现同样的一行和它自己的开关：对 Copilot、Grok、Droid 和 OpenCode，开关先开启 `@deepseek-ai/dsh-llm-agent-cli`，再开启该 CLI 的行；关闭时只关闭该行。在 Codex 卡片上，开关先开启 `@deepseek-ai/dsh-llm-codex`，再开启其 `llm-codex` 行；该行说明 Codex 在它的只读沙箱中回答，该沙箱可以读取工作区和运行命令，但被设置为阻止文件改动。某个产品的模型路由注册了它的 CLI 后，卡片显示该路由的条目，即使同一产品的子智能体先注册也是如此；不是订阅的登录会显示上述警告。安装中尚未包含这个按需 bundle 时，该行显示**在插件中安装**，并说明 dsh 尚未包含此模型路由。Antigravity 卡片说明它只能用作子智能体，因为其条款不允许将它用作其他应用的模型。
- **用作子智能体。** 开关开启该子智能体的 bundle。Copilot、Grok、Droid 和 OpenCode 共用 `@deepseek-ai/dsh-subagent-acp-agents`，开关先开启该 bundle，再开启该 CLI 的行；关闭其中一个时只关闭它的行。安装中尚未包含的按需子智能体（例如 Codex 的）显示**在插件中安装**而不是开关，它会关闭设置，在插件页面打开该 bundle，在那里下载并安装。

每个开关都通过 Host 插件管理器，调用与插件页面相同的 `setBundleEnabled` 和 `setPluginEnabled`，然后读回各项用途。Host 实时应用变更时，该用途无需重启即可运行。需要重启、被更高优先级配置覆盖或失败的切换会在其所在行下方说明。只在下次启动时生效的 bundle 会请用户重启后再次开启该 CLI，因为它的行要等 bundle 运行后才存在。同一时间只运行一个切换。只有可以调用 `pluginManager/setBundleEnabled` 和 `agentAccounts/list` 的 Peer 才有这个区块，所有者始终可以。安装不含某项用途时区块会说明，由安装管理的开关会被禁用。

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

Host 半部是一个空的 `apply`，只为让此包拥有一个 Loader 行，客户端模块系统据此提供浏览器半部。浏览器半部注册 `settings.agentAccounts` 词典，并在 `ctx.inject(['remote:agentAccounts'])` 中基于 Remote 的 `list` 和 `refresh` 创建一个 `AgentAccountsController` 和一个 `ActivationsController`。账号控制器让并发加载共享一次列表读取，每个 CLI 同时至多运行一次重新检查，并通过一个在连接重置和插件卸载时都会推进的代号，丢弃此后到达的结果；卸载后不再调用 Host；在 `plugin-manager/changed` 或 `llm/adapters-updated` 之后开始的读取会取代正在运行的读取，因为后者的结果可能早于注册 CLI 的插件。用途控制器从 Claude Code 路由开始，跟踪每次列表读取在条目 `activations` 中列出的每项用途，出现新用途时重新读取。它在 `ctx.inject(['remote:pluginManager'])` 和 `whenAccess('pluginManager/setBundleEnabled')` 中挂接 `pluginManager` Remote，用一次 `listBundles` 调用读取所有跟踪的 bundle，只有某个跟踪的行有 Loader 条目时才调用 `listPlugins`。没有行的开关调用 `setBundleEnabled`。有行的开关先读取其 bundle，开启时先选中该 bundle，再读取一次以获得该行的条目，然后调用 `setPluginEnabled`，每一步之间都检查管理器是否仍然挂接。每次切换都以读取所有用途结束，在最新一次读取结束之前保持开关禁用。抛出异常的调用视同被 Host 拒绝，因此开关不会一直处于忙碌状态。访问权限或 Remote 消失时，控制器解除挂接、读为 `unavailable`，并丢弃迟到的结果。用途控制器已挂接且 Peer 可以列出 CLI 时，区块以 id `subscriptions` 注册到 `settings.models.account-routes`；它把带有用途的已列出条目按产品分组，Claude Code 卡片的登录状态来自该路由自己的条目。**打开插件**和**在插件中安装**使用 `ctx.pluginNavigation`，页面用自己的 `ctx.inject(['pluginNavigation'])` 跟踪它是否可用。区块不会收到 `close`，因此**在插件中安装**先用 `closeTopModal` 关闭设置对话框。页面通过 `ctx.remoteAccess.whenAccess('agentAccounts/list')` 以 id `agent-accounts`、顺序 30 注册到 `settings.section`。`AgentAccountsSection` 通过注入的 Hook 读取控制器的 store，并把每个封闭的状态联合映射为对应的圆点、标签、方式和说明。首次读取渲染一个对辅助技术标记为忙碌的列表骨架，由多个子智能体提供方注册的产品以各自的提供方 id 作标题。

| 文件 | 作用 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | 词典、访问门控、Host 变化后的重新读取，以及 `settings.section` 和 `settings.models.account-routes` 注册 |
| [`src/client/agent-accounts-controller.ts`](src/client/agent-accounts-controller.ts) | 页面状态、共享的列表读取，以及逐个 CLI 的重新检查和用量额度检查 |
| [`src/client/AgentAccountsSection.tsx`](src/client/AgentAccountsSection.tsx) | 页面、其卡片及空状态 |
| [`src/client/activation-controller.ts`](src/client/activation-controller.ts) | 通过插件管理器读取各项用途、切换 bundle 或行，及其结果 |
| [`src/client/SubscriptionsSection.tsx`](src/client/SubscriptionsSection.tsx) | 模型页面上的订阅区块及其卡片 |
| [`src/client/QuotaLine.tsx`](src/client/QuotaLine.tsx) | 卡片的用量额度行、它显示的窗口及其**更新**按钮 |
| [`src/client/AccountParts.tsx`](src/client/AccountParts.tsx) | 页面与区块共用的方式和结果文案、状态的显示内容、状态行、带复制按钮的登录命令，以及加载占位 |
| [`src/client/locales.ts`](src/client/locales.ts) | 八种语言的文案 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [智能体账号](../../subagent/agent-accounts/README.zh.md)——页面读取的 Host Service 和 Remote。
- [ui-settings](../ui-settings/README.zh.md)——设置外壳，以及页面注册进的 `settings.section` 插槽。
- [ui-settings-models](../ui-settings-models/README.zh.md)——模型页面，以及区块注册进的 `settings.models.account-routes` 插槽。
- [智能体 CLI 目录](../../subagent/agent-cli-catalog/README.zh.md)——已知的智能体 CLI、它们的状态检查，以及每个条目的 `activations` 列出的用途。
- [Claude Code 模型路由](../../llm/llm-claude-code/README.zh.md)——Claude Code 模型开关开启的 bundle 及其注册的 CLI。
- [智能体 CLI 模型路由](../../llm/llm-agent-cli/README.zh.md)——Copilot、Grok、Droid 和 OpenCode 模型开关开启其中各行的共用 bundle。
- [Codex 模型路由](../../llm/llm-codex/README.zh.md)——Codex 模型开关开启的按需 bundle。
- [ACP 智能体子智能体](../../subagent/subagent-acp-agents/README.zh.md)——Copilot、Grok、Droid 和 OpenCode 子智能体开关开启其中各行的共用 bundle。
- [插件管理器](../ui-plugin-manager/README.zh.md)——插件页面，开关调用的也是它的 `setBundleEnabled` 和 `setPluginEnabled`，按需子智能体也在那里安装。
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
- **不启动终端**——卡片会显示并复制 `claude auth login`，但无法打开一个已输入该命令的终端：设置页面没有可打开其终端的会话，也没有只输入而不运行命令的终端 API。
- **仅限子智能体的名单在客户端**——是区块而不是目录把 Antigravity 的 bundle 标为仅限子智能体。
- **重启后再次开启**——只在下次启动时生效的共用 bundle 会让其行保持关闭，因此用户在重启后需要再次开启该 CLI。
- **一次一个切换**——其他切换要等正在运行的切换及其后的读取结束。
- **套餐名保持原样**——套餐名是厂商自己的名称（例如 `max`），不会翻译。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
