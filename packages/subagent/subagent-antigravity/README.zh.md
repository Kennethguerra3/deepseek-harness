---
description: "一次性 Antigravity 子智能体提供方，供用户把任务委派给已登录的 Antigravity CLI，也供维护者了解其配置、权限与失败报告。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-subagent-antigravity

[English](README.md) | 中文

## 概述

启用 `@deepseek-ai/dsh-subagent-antigravity`，即可把任务委派给运行 dsh 的计算机上已安装并登录的 Google Antigravity CLI（`agy`）。每次委派都会在父会话的工作区中启动一个无人值守的 Antigravity 智能体，并返回其答案或安全的失败诊断。除非配置指定模式，否则运行为只读。Antigravity 保留自己的登录、套餐与工具；dsh 从不读取其凭据。它是子智能体，不是模型路由：Antigravity 的模型不会出现在模型选择器中。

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

安装 Antigravity CLI，在终端运行一次 `agy login`，然后在 Web 或 Desktop 插件页启用 **Antigravity 子智能体**。**设置 → 智能体账号**显示该 CLI 是否已登录。

### 安装 Bundle

此 bundle 随 dsh 提供，默认关闭，列在插件页的**实验性**分组中（需展开其余条目）。它的配置层注册提供方和全局工具 `subagent_antigravity`；只有委派时才会启动 CLI。此层只插入 Host 条目，因此任何配置都可以选择它。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `providerName` | `antigravity` | `ctx.subagents` 上的注册名称；每个已挂载实例都需要自己的名称，且 `llm-claude-code` 为保留名称 |
| `executable` | `agy` | CLI：绝对路径，或每次运行时在 `PATH` 中查找的名称 |
| `model` | CLI 的设置 | `agy models` 列出的模型标识，例如 `gemini-helium-low`；形似命令行选项的值（例如 `--dangerously-skip-permissions`）会被拒绝 |
| `mode` | 只读 | `accept-edits` 批准对工作区文件的编辑；`auto` 还批准在 CLI 终端沙箱内运行的操作 |
| `env` | `{}` | 叠加在已清理凭据的父环境之上的显式子进程环境 |
| `disposeGraceMs` | `3000` | CLI 进程各终止层级之间的宽限 |
| `maxEventLength` | `8388608` | 接受的 CLI 单行事件的最大长度，以 UTF-16 码元计 |
| `maxAnswerLength` | `1048576` | 接受的 CLI 答案文本的最大长度，以 UTF-16 码元计 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-subagent-antigravity)列出每个受支持字段。

### 权限

未设置 `mode` 时，运行为只读。提供方仅为该次运行传递 `--settings`：关闭 CLI 的 `auto` 模式，关闭对工作区外的访问，并对所有文件写入、命令、MCP 工具、浏览器操作和网页设置拒绝规则。CLI 的文档说明，拒绝规则优先于任何模式和允许规则。必须显式指定模式：未做任何设置时，CLI 以 `auto` 启动无头运行，会不经询问就编辑文件并运行命令。

CLI 的规则针对访问类别，无法表达“其余一律禁止”，因此没有类别的工具（例如图像生成、定时任务或子智能体）需要第二道检查。提供方读取 CLI 报告的每个工具步骤；遇到既不是读取工具、也不在拒绝规则范围内的工具，或遇到被拒绝却仍然完成的工具时，立即结束进程并报告 `read-only` 失败。网页搜索也在其中，因为查询可能带走工作区内容。被 CLI 拒绝的尝试不会结束运行；智能体会继续，并可以说明这一点。

该智能体通过命令列出和搜索文件，因此只读运行只能打开已知路径的文件。请在任务中写明文件。

钩子不受这些限制约束。只读运行期间，CLI 同样会执行 `~/.gemini/config/hooks.json`、工作区 `.agents/hooks.json` 以及已安装插件中的命令，且没有可将其关闭的会话设置。在不信任的工作区中委派之前，请先检查它们。

设置为 `accept-edits` 或 `auto` 时，提供方不传递设置，也不检查工具：其余权限由用户自己的 `~/.gemini/antigravity-cli/settings.json` 决定，包括其中的 `permissions.allow` 规则。无头运行中没有人能回答权限提示，因此 CLI 会拒绝需要提示的操作并继续运行，且仍可能成功结束；其提示写入 Host stderr。

发布运行之前，提供方还会检查 CLI `init` 事件中的权限模式。只读运行接受 `request-review` 或 `strict`；设置了 `mode` 的运行还接受 `proceed-in-sandbox`。其他值（包括 `always-proceed`）或缺失该值都会结束进程，并报告 `permission-mode` 失败。对于 `accept-edits` 和 `auto`，CLI 同样报告 `request-review`，因此这项检查无法显示当前生效的模式。提供方从不传递 `--dangerously-skip-permissions`，也不提供相应选项。dsh 自身的权限模式不会传到子级。

### 你会得到什么

任务被接受时，父智能体收到子级名称；完成时收到包含答案的通知，或包含停止原因与诊断的通知。取消运行会结束 CLI 进程；它已经做出的更改会保留。

### 失败与恢复

诊断只包含阶段、类别、报告的状态和进程退出信息。CLI 自己的说明（例如未知的模型名称）保留在 Host 日志中。

| 类别 | 含义与下一步 |
|---|---|
| `executable-not-found` | `PATH` 中没有 `executable` 指定的程序；请安装 CLI 或设置其绝对路径 |
| `product-error` | CLI 报告运行失败；请在 Host 日志中查看其消息 |
| `permission-mode` | CLI 报告的权限超出配置允许的范围；请在 CLI 设置中将 `toolPermission` 设为 `request-review` |
| `read-only` | 只读运行使用了不只是读取的工具，其名称见 Host 日志；请缩小任务范围，或在确实需要更改时设置 `mode` |
| `output-limit` | 单行事件或答案超过 `maxEventLength` 或 `maxAnswerLength` |
| `process`、`process-start` | 进程在给出结果前结束，或无法启动 |
| `invalid-result`、`protocol` | 运行成功但没有答案，或输出了文档所述事件以外的内容 |

加载 [`ctx.agentAccounts`](../agent-accounts/README.zh.md) 时，提供方在其中注册该 CLI，设置页显示 `agy login --status` 的结果；该命令只报告状态并退出，不会打开登录。发生 `product-error` 或 `process` 失败后，提供方会再次运行它；若它报告未登录，失败会变为 `AGENT_ACCOUNT_SIGNED_OUT`，并附上供用户运行的 `agy login` 命令。状态行包含账号的电子邮件地址，该地址从不离开提供方。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 设计理念

Google 的[条款](https://antigravity.google/terms)允许以无头模式运行未修改的 CLI，并允许从另一个 harness 将其作为子智能体调用，但禁止把它改作外部智能体循环的原始模型代理。因此，提供方交出完整任务，并把智能体循环、提示词和工具留给 Antigravity。不要把本包改成模型路由。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：配置、提供方与账号注册、CLI 查找 |
| [`src/run.ts`](src/run.ts) | 运行生命周期：参数、发布、结果、取消、清理 |
| [`src/events.ts`](src/events.ts) | CLI `stream-json` 事件的读取器 |
| [`src/read-only.ts`](src/read-only.ts) | 只读运行的设置及其工具步骤检查 |
| [`src/account.ts`](src/account.ts) | 来自 `agy login --status` 的登录状态 |
| [`src/failure.ts`](src/failure.ts) | 错误类、错误码与安全诊断 |
| [`cordis.patch.yml`](cordis.patch.yml) | 注册提供方及其委派工具的配置层 |

### 运行流程

每次运行启动 `agy --input-format stream-json --output-format stream-json --disable-slash-commands --no-server`，在已配置时加上 `--model=<标识>`，并加上 `--mode=<模式>` 或只读的 `--settings=<JSON>`。任务是标准输入上的一行 JSON，随后标准输入关闭。`--no-server` 让智能体留在 dsh 拥有的进程内，而不是进入会比运行存活更久的共享服务器。运行在 CLI 的 `init` 事件到达且其权限模式被接受后发布，在其 `result` 事件时结算。

`result` 事件的 `usage` 给出本次运行的词数。提供方在 `input_tokens` 和 `output_tokens` 为非负整数时把它们复制到结果的 `usage`，无法读取的计数会被丢弃；`input_tokens` 不含 CLI 单独报告的 `cache_read_tokens`，思考词数不会被复制。失败或被取消的轮次保留其 `result` 事件携带的计数。`result` 中没有可读计数的运行不返回 `usage`。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Subagent 子系统](../../../docs/subsystems/subagent.zh.md)——服务约定、提供方约定与终态结果。
- [Codex 子智能体提供方](../subagent-codex/README.zh.md)——本提供方所遵循的兄弟提供方。
- [Antigravity 无头模式](https://antigravity.google/docs/cli/headless)——本提供方使用的 CLI 接口。

-----

<a id="model-experience"></a>
## 模型体验

### 子级请求

#### 模型看到什么

Antigravity 智能体在新对话中以一条用户消息接收任务的文本块，并使用 CLI 自己的系统提示词、工具、规则文件和设置。dsh 不添加任何内容。

#### Token 影响

子级使用 Antigravity 套餐的配额。其 token 不会进入父级上下文。

#### KV Cache 影响

与父级请求缓存相互独立。

### 父级调度与结果（间接）

#### 模型看到什么

通过 `dsh-tool-subagent`，父模型先收到子级名称，随后收到答案，或带停止原因与安全诊断的失败通知；CLI 未登录时，诊断前还有[登录文本](../agent-accounts/README.zh.md#model-experience)。失败或被取消的运行还会返回智能体最近一条消息的文本。工具活动、stderr 以及 CLI 自己的错误文本不会被复制；报告的词数作为模型看不到的通知元数据进入父级日志。

#### Token 影响

父级输入会增加启动确认和完成通知。

#### KV Cache 影响

两者都追加在可复用的父级请求前缀之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **每次运行一个进程、一个对话和一个轮次**——没有追加输入、恢复或进度流。
- **对话由 CLI 保存**——无头 `agy` 没有不保存的选项；委派的运行会出现在 `agy conversations list` 中。
- **只读依赖 CLI**——拒绝规则由 CLI 执行，所用工具也由它报告；dsh 不对该进程做沙箱隔离。规则未覆盖的工具在开始时才被报告，因此进程结束前它可能已经产生作用。会话设置可能替换而不是补充用户自己的 `permissions`，因此用户禁止读取某个工作区文件的 `deny` 规则可能不生效。检查 `init` 事件之前，任务已经写入标准输入。
- **没有计划模式**——斜杠命令关闭时，CLI 会忽略 `--mode plan`；提供方始终关闭斜杠命令，使以 `/` 开头的任务仍是任务。
- **不捆绑 CLI**——版本取决于已安装的版本，且它会自行更新。事件格式已对照 1.6.5 核对。
- **登录方式取自一行状态文本**——`Google OAuth` 显示为订阅，尽管此类账号也可能由组织的 Google Cloud 项目付费。
- **没有总时长超时或回滚**——由调用方取消耗时工作，取消前做出的更改会保留。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

无。

</details>
