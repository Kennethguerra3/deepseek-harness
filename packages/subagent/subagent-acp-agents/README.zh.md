---
description: "由用户自己订阅的智能体 CLI（GitHub Copilot、Grok Build、Factory Droid、OpenCode）支持的只读子智能体，供启用它们的用户，以及其目录、限制与失败报告的维护者使用。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-subagent-acp-agents

[English](README.md) | 中文

## 概述

启用 `@deepseek-ai/dsh-subagent-acp-agents`，即可把只读任务委派给 GitHub Copilot、Grok Build、Factory Droid 或 OpenCode；它们须安装在运行 dsh 的计算机上，并用你自己的套餐登录。每次委派都会在父会话的工作区中启动该 CLI，经 Agent Client Protocol 发送一个任务，并返回答案或安全的失败诊断。每个 CLI 各有自己的插件行，默认关闭。dsh 从不读取 CLI 的凭据，也从不替它登录。它们是子智能体，不是模型路由：其模型不会出现在模型选择器中。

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

安装一个 CLI，在终端登录一次，在 Web 或 Desktop 插件页启用 **ACP 智能体 CLI 子智能体**，然后打开该 CLI 对应的行。**设置 → 智能体账号**显示其状态。

| CLI | 行 | 工具 | 登录 | 已核对版本 |
|---|---|---|---|---|
| GitHub Copilot | `subagent-copilot` | `subagent_copilot` | `copilot login` | 1.0.129 |
| Grok Build | `subagent-grok` | `subagent_grok` | `grok login` | 1.0.122 |
| Factory Droid | `subagent-droid` | `subagent_droid` | `droid` | 仅依据文档 |
| OpenCode | `subagent-opencode` | `subagent_opencode` | `opencode auth login` | 1.19.4 |

表中列出的是支持 Agent Client Protocol、使用用户自己的套餐登录、并且能以只读方式启动的智能体 CLI。**已核对版本**是核对其启动选项时所用的版本；Factory Droid 仅依据其文档核对。列入此表不代表其厂商的认可、关联或支持。

### 安装 Bundle

此 bundle 随 dsh 提供，列在插件页的**实验性**分组中（需展开其余条目）。它的配置层为每个 CLI 插入一个提供方行和一个全局工具行。提供方行默认禁用，而工具只有在其提供方已注册时才出现，因此仅启用 bundle 不会给模型带来任何东西。只有委派时才会启动 CLI。此层只插入 Host 条目，因此任何配置都可以选择它。

### 配置

每个 CLI 都是独立的 Loader 入口：`@deepseek-ai/dsh-subagent-acp-agents/copilot`、`/grok`、`/droid` 和 `/opencode`。入口固定了命令行，任何字段都不能扩展它。所有入口接受相同的字段。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `providerName` | `copilot`、`grok`、`droid` 或 `opencode` | `ctx.subagents` 上的注册名称；每个已挂载实例都需要自己的名称，且 `llm-claude-code` 为保留名称 |
| `executable` | CLI 的常用名称 | CLI：绝对路径，或每次运行时在 `PATH` 的绝对路径文件夹中查找的名称；在 Windows 上须为 `.exe` 或 `.com` 文件 |
| `model` | CLI 的设置 | 模型 id，OpenCode 的形式为 `provider/model`；形似命令行选项的值会被拒绝，`/droid` 则拒绝任何值 |
| `env` | `{}` | 叠加在已清理凭据的父环境之上的显式子进程环境；本包自行设置的变量，或会扩大 CLI 权限的变量，都会被拒绝 |
| `disposeEofGraceMs` | `6000` | CLI 的输入关闭后自行结束的时间 |
| `disposeGraceMs` | `3000` | CLI 进程各终止层级之间的宽限 |
| `maxMessageBytes` | `8388608` | 接受的 CLI 单条协议消息的最大长度，以字节计 |
| `maxOutputLength` | `1048576` | 每次运行保留的答案文本与工具调用 id 的上限，以 UTF-16 码元计 |

### 权限

每次运行都是只读的，没有字段可以添加参数、工具或权限。但运行什么仍由编写配置的人决定：`executable` 可以指向其他程序，`env` 接受其他任何变量。对于表中的 CLI，这一限制由三层保证：

1. 命令行只向 CLI 的智能体提供读取和搜索文件的工具，见[目录](#command-lines)。
2. dsh 不向 CLI 提供自己的文件或终端访问，并拒绝每个权限请求。
3. dsh 读取 CLI 报告的每个工具调用。类别不是 `read` 或 `search` 的调用一旦开始运行，就会结束进程，并使运行以 `forbidden-tool` 失败。dsh 无法读取的工具调用，或状态、类别不在 ACP 定义之内的调用，也会结束运行。被 CLI 自己拒绝的调用则不会。

运行会继承 dsh 的环境，因此其中的变量可能扩大 CLI 的权限。无论 `COPILOT_ALLOW_ALL` 的值是什么，即使是 `false`，Copilot 1.0.80 都会把它当作 `--allow-all-tools`；`COPILOT_ASSISTED_APPROVAL` 会让一个模型裁判来回应权限请求。`OPENCODE_CONFIG` 和 `OPENCODE_CONFIG_DIR` 会加入额外配置，可能定义下文规则之外的智能体、插件和工具；`OPENCODE_TEST_MANAGED_CONFIG_DIR` 会移动受管文件夹，而 OpenCode 在这些规则之后合并该文件夹。只要设置了这类变量，无论其值如何，dsh 都不启动运行，也不改动该变量。插件的 `env` 同样不能设置它们。

第三层只能发现，不能阻止。工具在开始时才被报告，因此进程结束前它可能已经产生作用。

CLI 的其他行为不受 dsh 控制。CLI 在 dsh 沙箱之外以你账户的权限运行，并读取它自己的配置。在该配置或工作区中设置的钩子、插件和 MCP 服务器仍可能启动，而它们的命令不是 dsh 能看到的工具调用。其中两个 CLI 收窄了这一点。OpenCode 以 `--pure` 运行，不加载外部插件，也不使用工作区自身的配置：不会读取其中的 `opencode.json`、`.opencode` 文件夹、`AGENTS.md` 和 `CLAUDE.md`。Grok 保持文件夹信任开启，因此未知工作区的钩子、插件和 MCP 服务器不会启动。一旦你在 Copilot 中信任了该文件夹，Copilot 就会启动工作区的钩子、插件和 MCP 服务器；并且它总是把工作区的 `AGENTS.md` 当作指令，因为它在 ACP 下忽略 `--no-custom-instructions`。在不信任的工作区中委派之前，请先检查这些配置。CLI 还可以读取工作区之外的文件，而它读取的内容会发送给其厂商。OpenCode 不能这样做，其 `read` 工具也拒绝 `.env` 文件，除非它的受管配置或组织配置允许（见下文的限制）；它的 `grep` 仍可能显示 `.env` 文件中的行。dsh 自身的权限模式不会传到子级。

### 你会得到什么

任务被接受时，父智能体收到子级名称；完成时收到包含答案的通知，或包含停止原因与诊断的通知。取消运行会结束 CLI 进程。

### 失败与恢复

找不到 CLI 时，在启动任何东西之前就以 `ACP_AGENT_NOT_INSTALLED` 失败；`ACP_AGENT_LOOKUP_FAILED` 表示查找本身失败。`ACP_AGENT_NOT_EXECUTABLE` 表示 `executable` 在 Windows 上指向脚本；请改为 `.exe` 文件。`ACP_AGENT_UNSAFE_ENVIRONMENT` 会写明一个扩大 CLI 权限的变量；请从环境中移除它并重启 dsh。其他诊断会写明产品、阶段和类别。Host 日志记录相同的事实和错误码。CLI 自己的说明不会被记录，其 stderr 会被丢弃，因为两者都可能引用任务或你的账户。

| 类别 | 含义与下一步 |
|---|---|
| `authentication` | CLI 未登录；请在终端运行消息中给出的命令 |
| `forbidden-tool` | CLI 使用了不只是读取的工具，消息中写明其类别；请缩小任务范围 |
| `session-config` | OpenCode 没有接受 dsh 的只读智能体，因此未发送任务；请检查已安装的版本 |
| `protocol` | CLI 发送了 dsh 无法读取的会话更新；请检查已安装的版本 |
| `output-limit` | 单条消息或答案超过 `maxMessageBytes` 或 `maxOutputLength` |

其余类别见 [ACP 提供方](../subagent-acp/README.zh.md#failure-and-recovery)。

### 智能体账号

加载 [`ctx.agentAccounts`](../agent-accounts/README.zh.md) 时，每个已启用的提供方都在其中注册自己的 CLI。这些 CLI 都没有可供 dsh 运行、又能报告登录状态的命令，因此 dsh 运行 `<cli> --version`；CLI 有响应时，设置显示**已安装，无法检查登录**。找不到的 CLI 显示**未安装**。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 设计理念

目录是封闭的：每一行选择一个条目，配置不能添加参数。CLI 的套餐为该 CLI 自己的智能体付费；因此提供方交出完整任务，并把智能体循环、提示词和工具留给 CLI。不要把本包改成模型路由，也不要读取 CLI 保存的令牌来直接调用其服务。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/copilot.ts`](src/copilot.ts)、[`src/grok.ts`](src/grok.ts)、[`src/droid.ts`](src/droid.ts)、[`src/opencode.ts`](src/opencode.ts) | 每个 CLI 一个 Loader 入口 |
| [`src/provider.ts`](src/provider.ts) | 各入口共用的配置、提供方与账号注册 |
| [`src/index.ts`](src/index.ts) | 包的根入口；没有运行时 API |
| [`src/catalog.ts`](src/catalog.ts) | 四个 CLI：命令行、环境、登录与状态命令 |
| [`src/executable.ts`](src/executable.ts) | CLI 查找，包括 Windows 上 npm 脚本背后的可执行文件 |
| [`src/account.ts`](src/account.ts) | 供设置页使用的安装状态 |
| [`src/failure.ts`](src/failure.ts) | CLI 启动之前的错误类与错误码 |
| [`grok-read-only.md`](grok-read-only.md) | 列出两个工具的 Grok 智能体配置 |
| [`cordis.patch.yml`](cordis.patch.yml) | 注册各提供方及其委派工具的配置层 |

协议客户端、其防护与诊断位于 [`@deepseek-ai/dsh-subagent-acp/run`](../subagent-acp/README.zh.md#start-a-guarded-run)。

`./catalog`、`./executable` 和 `./account` 入口为 [`@deepseek-ai/dsh-llm-agent-cli`](../../llm/llm-agent-cli/README.zh.md) 的模型路由和[智能体 CLI 目录](../agent-cli-catalog/README.zh.md)逐个打包。每个包各带一份 `AcpAgentError`，因此 `account.ts` 依据共享的 `HarnessError` 基类和错误码 `ACP_AGENT_NOT_INSTALLED`，而不是依据类，识别 `locateAgent` 没有找到的 CLI。

<a id="command-lines"></a>
### 命令行

```text
copilot  --acp --available-tools=view,grep,glob --deny-tool=write --deny-tool=shell --deny-tool=url --deny-tool=memory --disable-builtin-mcps [--model=<id>]
grok     agent --no-leader --agent-profile=<package>/grok-read-only.md [--model=<id>] stdio
droid    exec --output-format acp --only-tools Read,Grep,Glob
opencode acp --pure
```

OpenCode 没有限定工具的选项，因此由 `OPENCODE_CONFIG_CONTENT` 定义智能体 `dsh-read-only`，其规则拒绝读取和搜索以外的一切；只有会话报告该智能体为其模式时，运行才会被接受。OpenCode 会把该定义合并到其全局文件之上，而文件中按名称写的规则可能优先于总体拒绝。因此该定义还按名称拒绝每项会产生作用的权限，并由 `OPENCODE_DISABLE_PROJECT_CONFIG` 排除工作区的文件；同时还设置了 `OPENCODE_CONFIG_PROJECT_DISABLE`，以备以后的版本改用这个名称。`OPENCODE_PERMISSION` 对每个智能体应用相同的规则，同时取代继承的值。语言服务器被关闭，因为它们是 OpenCode 会启动或下载的程序。无论用户如何设置，`GROK_FOLDER_TRUST=1` 都让 Grok 的文件夹信任保持开启。`--no-leader` 让 Grok 留在 dsh 拥有的进程内，而不是进入共享进程。Copilot、Grok 和 OpenCode 还会收到阻止它们在运行期间自行更新的变量。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Subagent 子系统](../../../docs/subsystems/subagent.zh.md)——服务约定、提供方约定与终态结果。
- [ACP 子智能体提供方](../subagent-acp/README.zh.md)——这些提供方共用的协议客户端，也是适用于任何其他 ACP 命令的提供方。
- [Antigravity 子智能体提供方](../subagent-antigravity/README.zh.md)——面向没有 ACP 的 CLI 的兄弟提供方。
- [模型提供商](../../../docs/user/guide/providers.zh.md#coding-plans-with-a-key)——提供密钥、无需插件的套餐。

-----

<a id="model-experience"></a>
## 模型体验

### 子级请求

#### 模型看到什么

CLI 的智能体在新会话中以一条用户消息接收任务的文本块，并使用 CLI 自己的系统提示词、规则文件和设置，以及目录为它保留的读取工具。Grok 还会收到 `grok-read-only.md` 的文本。

#### Token 影响

子级使用 CLI 所登录套餐的配额。其 token 不会进入父级上下文。

#### KV Cache 影响

与父级请求缓存相互独立。

### 父级调度与结果（间接）

#### 模型看到什么

通过 `dsh-tool-subagent`，父模型先收到子级名称，随后收到答案，或带停止原因与安全诊断的失败通知。CLI 未登录时，诊断会要求模型请用户运行登录命令。失败或被取消的运行还会返回已收到的答案文本。工具活动、stderr 以及 CLI 自己的错误文本不会被复制。

#### Token 影响

父级输入会增加启动确认和完成通知。

#### KV Cache 影响

两者都追加在可复用的父级请求前缀之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限只读**——编辑文件的模式延期实现。
- **只读依赖 CLI**——dsh 不对该进程做沙箱隔离，并且只能看到 CLI 报告的工具调用。
- **Factory Droid 依据其文档实现**——编写本包时没有运行过它。它的选项和工具类别可能不同；未知的工具类别会结束运行。
- **不包含 Kiro**——它的 ACP 命令行没有限制工具的选项，而 `--workspace-trust=untrusted` 不是沙箱，因此 dsh 无法让它保持只读。
- **你自己的 OpenCode 配置中定义的工具不在保护范围内**——如果全局文件在智能体 `dsh-read-only` 下按名称允许这样的工具，它仍被允许；它报告的类别仍会结束运行。
- **OpenCode 的受管配置和组织配置在 dsh 的规则之后合并**——OpenCode 1.19.4 会在 dsh 的规则之后合并机器管理员管理的文件夹（Windows 上为 `%ProgramData%\opencode`，Linux 上为 `/etc/opencode`，macOS 上为 `/Library/Application Support/opencode`）以及你已登录的 OpenCode 组织的远程配置；该组织记录在 OpenCode 的数据库中，`OPENCODE_DB` 可以移动该数据库。其中的规则会生效。允许会产生作用的工具的规则，在该工具报告其类别时仍会结束运行；但让 `read`、`grep` 和 `glob` 读取工作区之外的文件或 `.env` 文件的规则不会被察觉，因为它们报告的是 dsh 接受的类别。
- **Droid 不能列出目录**——它的列目录工具未被启用，因为其报告的类别未知。
- **在 Windows 上 VS Code 可能代替 Copilot 响应**——VS Code 把自己的 `copilot.exe` 放在 `PATH` 中；它会启动所找到的 GitHub Copilot CLI，找不到时则在终端中提示安装。如果它排在前面，dsh 就会使用它；要跳过它，请把 `executable` 设为 CLI 自己的 `copilot.exe`。
- **不会告知父模型子智能体是只读的**——委派工具的描述对所有提供方都相同。
- **不捆绑 CLI**——各版本取决于已安装的版本。
- **会话由 CLI 保存**——委派的运行可能出现在它自己的历史中。
- **一个 CLI 可以有多种登录**——dsh 无法判断某次运行使用的是套餐，还是在 CLI 中配置的 API 密钥。
- **每次运行一个进程、一个会话和一个轮次**——没有追加输入、恢复或进度流，也没有总时长超时。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

无。

</details>
