---
description: "只读模型路由：通过你用自己的 ChatGPT 套餐登录的 Codex 回答会话中的对话。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-llm-codex

[English](README.md) | 中文

## 概述

在模型选择器中选择 Codex，即可从此 bundle 安装、并用你自己的 ChatGPT 套餐登录的 Codex 获得流式回答。每条消息都会在会话的文件夹中、在 Codex 的只读沙箱内启动一次 Codex，并把整段对话作为它的任务。dsh 拒绝 Codex 请求的每一项批准；Codex 开始任何不只是读取的步骤时，dsh 会结束该请求。dsh 的工具和访问模式都到不了 Codex，dsh 也从不读取 Codex 的登录文件。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

此包是由 dsh 按需安装的实验性官方 bundle，与 [Codex 子智能体提供方](../../subagent/subagent-codex/README.zh.md#use-this-package)相同：**Plugins** 在离线时也会列出它，打开它时会通过常规的 bundle 安装程序安装它以及 Codex。它的路由默认关闭，因此还要打开 `llm-codex` 行。在运行 dsh 的电脑上，在终端中登录一次：运行 `codex login`，并用 ChatGPT 登录。任何使用同一个 Codex 主目录（`CODEX_HOME`，未设置时为 `~/.codex`）的 Codex CLI 都与该路由共享这次登录；如果该行的 `env` 设置了 `CODEX_HOME`，请用相同的值登录。dsh 不会替你登录或登出。

| 行 | 模型选择器中的提供方 | 运行的 Codex | 登录命令 |
|---|---|---|---|
| `llm-codex` | `codex-cli`，**Codex (subscription)** | [`@deepseek-ai/dsh-subagent-codex`](../../subagent/subagent-codex/README.zh.md) 的 `@openai/codex` 包，而不是 `PATH` 中的 `codex` | `codex login` |

模型选择器列出 `default`（以 Codex 自己的模型设置运行）以及 `models` 中的每个 id，该 id 会作为线程的模型传给 Codex。每个模型都带有 **Read-only** 标签，并有一段说明指出 dsh 的工具对它不可用。Codex 写出回答时，回答会以流式进入聊天：包括除 commentary 之外的每条智能体消息，消息之间隔一个空行。

每个请求之前，dsh 都会在会话的文件夹中运行 `codex login status`，只有当该命令报告 ChatGPT 登录时才启动 Codex。离开这次检查的只有登录方式：dsh 从不读取 `auth.json` 或任何 token。

该行运行期间，它还会以 id `llm-codex` 向智能体账户服务注册它的 Codex。随后，**Agent accounts** 页面和 **Models → Subscriptions** 下的 Codex 卡片会显示此路由运行的 Codex 的登录状态，该状态用同一条 `codex login status` 和该行的 `env` 读取，并取代[智能体 CLI 目录](../../subagent/agent-cli-catalog/README.zh.md)的条目，后者查找的是 `PATH` 上的 `codex`。

路由只服务于文件夹位于本机的已打开会话中的对话：

- 辅助请求（例如会话标题、压缩摘要、审查或翻译）会在 Codex 启动前以 `UNSUPPORTED_OPTION` 失败，因此不会在后台消耗你的套餐。请在 **Settings** 中为这些任务选择其他模型。
- 在执行主机上工作的会话，或文件夹已不存在的会话，会以 `AGENT_CLI_NO_WORKSPACE` 失败。
- 设置了 `temperature` 或非空 `stop` 列表的请求会以 `UNSUPPORTED_OPTION` 失败，设置了推理强度的请求会以 `UNSUPPORTED_REASONING_EFFORT` 失败。图片会以 `UNSUPPORTED_CONTENT` 失败。
- 任何失败都不会重试，因为再次运行智能体会重复它的工作。

| 失败 | 代码 | 处理方式 |
|---|---|---|
| Codex 未登录，或用 API key 或 ChatGPT 以外的方式登录 | `MISSING_CREDENTIAL` | 在终端中运行 `codex login`，用 ChatGPT 登录，然后重新发送消息 |
| `codex login status` 无法启动、没有在 `statusTimeoutMs` 内结束，或输出了 dsh 无法识别的状态 | `AGENT_CLI_FAILED` | 在终端中运行 `codex login status`，查看它报告的内容 |
| Codex 没有确认它的只读沙箱、请求了批准，或开始了不只是读取的步骤 | `AGENT_CLI_READ_ONLY_VIOLATION` | 检查文件夹中的改动：已经开始的步骤可能已经运行 |
| Codex 达到了你的 ChatGPT 套餐的用量上限 | `QUOTA` | 等待上限重置，或选择其他模型 |
| 对话超出了 Codex 模型的上下文窗口 | `CONTEXT_WINDOW_EXCEEDED` | 新建会话，或选择其他模型 |
| 回答超出了 `maxOutputLength` | `AGENT_CLI_OUTPUT_LIMIT` | 要求更短的回答，或调高 `maxOutputLength` |
| Codex 停止、崩溃或没有给出回答就结束 | `AGENT_CLI_FAILED` | 阅读消息中的固定事实：阶段、类别，以及已知时的 HTTP 状态码或退出码 |
| 你停止了请求 | `ABORTED` | 无 |

失败消息只包含固定事实，从不包含 Codex 写出的文本。

```yaml
- id: llm-codex
  name: '@deepseek-ai/dsh-llm-codex'
  config:
    models: [gpt-5-codex]
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `displayName` | `Codex (subscription)` | 模型选择器中的提供方名称 |
| `models` | `[]` | 除 `default` 外提供的 Codex 模型 id |
| `env` | `{}` | 叠加在去除凭据后的 dsh 环境之上的条目，例如 `CODEX_HOME` |
| `contextWindow` | `128,000` | 每个模型显示的上下文窗口 |
| `disposeGraceMs` | `3,000` | Codex 进程各终止层级之间的宽限时间 |
| `statusTimeoutMs` | `15,000` | 留给 `codex login status` 报告登录状态的时间 |
| `maxOutputLength` | `1,048,576` | 一个请求保留的回答文本上限，以 UTF-16 码元计 |

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

[`index.ts`](src/index.ts) 在 `ctx.llm` 上注册 [`@deepseek-ai/dsh-llm-agent-cli`](../llm-agent-cli/README.zh.md) 的一个 `AgentCliAdapter`，并使用 [`instructions.ts`](src/instructions.ts) 中的路由说明。该适配器检查每个请求，在这些说明之后把对话渲染成一段任务文本，并把驱动的事件转换成一个文本块。同一个包的 `ContextSessionFolders` 通过请求所属会话的 Agent 和工作目录服务找到该会话的文件夹。加载了 `ctx.agentAccounts` 时，`index.ts` 还会通过 `@deepseek-ai/dsh-llm-agent-cli` 的 `registerRouteAccount`，以插件名 `llm-codex` 注册 [`@deepseek-ai/dsh-subagent-codex`](../../subagent/subagent-codex/README.zh.md) 的 `./account` 入口中的 `CodexAccount`；该插件名正是目录中此路由的启用项所打开的行，因此注册表会列出它来取代目录的候选项。

[`driver.ts`](src/driver.ts) 为 Codex 实现 `AgentCliDriver`。[`sign-in.ts`](src/sign-in.ts) 先运行 `codex login status`，其输出由 [`@deepseek-ai/dsh-agent-accounts`](../../subagent/agent-accounts/README.zh.md) 的 `./codex` 入口读取。随后驱动用 [`@deepseek-ai/dsh-subagent-codex`](../../subagent/subagent-codex/README.zh.md) 的 `./run` 入口中的 `startCodexRun` 启动运行，使用 wire 模式 `read-only`，任何 Profile 都不能选择该模式。[`answer.ts`](src/answer.ts) 在 `maxOutputLength` 之内保留 wire 交出的回答文本，直到读取方取走。

只读设置有五层：

1. 两个进程都通过包内的 Codex 包装器以固定参数启动，即 `login status` 和 `app-server --stdio`，不带任何改变沙箱或批准的标志。
2. `thread/start` 请求 `approvalPolicy: "never"` 和 `sandbox: "read-only"`。只有当响应报告策略 `never` 以及不带网络访问的 `readOnly` 沙箱后，dsh 才用 `turn/start` 发送任务。
3. dsh 拒绝每个 `item/commandExecution/requestApproval` 和 `item/fileChange/requestApproval`，对 `item/permissions/requestApproval` 不授予任何权限，并结束运行。
4. Codex 报告 `fileChange`、`mcpToolCall`、`dynamicToolCall`、`collabAgentToolCall`、`webSearch` 或 `imageGeneration` 类型的条目时，运行随即结束，此后不再交出回答文本。
5. 登录检查只让使用 ChatGPT 登录的请求运行。

每个请求从登录检查之前就开始被跟踪。卸载该行时，会中止它正在运行的请求，并等待每个进程（包括仍在启动的进程）退出。

</details>

<a id="further-exploration"></a>
## 进一步探索

[配置模型](../../../docs/user/guide/providers.zh.md) · [智能体 CLI 路由](../llm-agent-cli/README.zh.md) · [Codex 子智能体提供方](../../subagent/subagent-codex/README.zh.md) · [LLM 流式传输](../../../docs/subsystems/llm-streaming.zh.md)

<a id="model-experience"></a>
## 模型体验

### 任务文本

#### What the model sees

模型是 Codex 自己的模型，位于 Codex 自己的指令和工具之后，dsh 既看不到也不改变它们。dsh 每个请求通过 `turn/start` 向它发送一段文本输入：先是下面的段落，然后是 [`@deepseek-ai/dsh-llm-agent-cli`](../llm-agent-cli/README.zh.md#model-experience) 渲染的对话格式和对话元素，原样不变。与 ACP 路由的段落不同，这一段让 Codex 用只读取的 shell 命令来读取和搜索，因为 Codex 正是用这些工具读取，而它的只读沙箱允许这些命令运行。`thread/start` 不添加任何指令：它只发送 `cwd`、`ephemeral`、`approvalPolicy`、`sandbox`，以及选择了 `default` 以外的模型时的 `model`。

##### Route instructions text

```markdown
# Read-only Codex route

You are answering through Codex, which runs outside the application that holds this conversation. The tools that the application's system message describes are not available to you on this route: do not try to call them. To read and search files in the current folder, run shell commands that only read, such as listing, searching, and printing files. Your sandbox is read-only: it blocks every change to files and network access. Do not edit files, apply patches, search the web, call MCP tools, start subagents, or generate images; the application ends the request when any of those starts. If the task needs a change to files or access to the network, say so and stop.
```

#### Token effect

一段约 320 个 token 的固定段落（路由说明和对话格式），然后每个请求都会重新发送整段对话，每条消息增加约十个 token 的元素包装。Codex 还会加入它自己的指令和工具，dsh 看不到这些内容。

#### KV Cache effect

固定段落之后只追加：延续对话的请求会原样重复先前的元素。每个请求都会启动新的临时 Codex 线程，因此任何复用都来自模型厂商的提示缓存，而不是 Codex。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **适用 Codex 的条款** —— 此路由面向个人使用：在你自己的电脑上，使用你用自己的 ChatGPT 套餐登录的 Codex。不要把它作为托管服务或商业服务的一部分提供。以上不构成法律建议。
- **只读，且没有 dsh 的工具** —— Codex 在它的只读沙箱内用它自己的工具回答，该沙箱被设置为阻止文件改动。dsh 检查 Codex 是否报告了这个沙箱，但不保证该沙箱能阻止每一项改动。dsh 的工具、技能和 MCP 服务器对 Codex 都不可用。
- **dsh 的访问模式到不了 Codex** —— Codex 在它自己的沙箱内以你账户的权限运行，dsh 中选择的访问模式不会改变它能读取的内容。
- **条目层只能发现，不能阻止** —— Codex 在开始某个条目时才报告它，因此不只是读取的步骤可能在 dsh 结束运行前已经起作用。
- **沙箱属于 Codex** —— dsh 检查 Codex 是否报告了它的只读沙箱，而不检查该沙箱在各操作系统上是否可靠。`thread/start` 响应中的 `activePermissionProfile` 字段不会被检查。
- **Codex 自己的配置仍然生效** —— dsh 不读取也不覆盖 Codex 的配置，因此其中配置的 MCP 服务器可能启动，Codex 也能读取文件夹之外的文件。Codex 读取的内容会发送给 OpenAI。
- **Codex 的读取不在会话记录中** —— 记录包含任务文本和回答，不包含 Codex 为写出回答而读取的文件或运行的命令。
- **只服务对话** —— 标题、压缩、审查和其他辅助任务需要其他模型。
- **每条消息两个进程** —— 每个请求都会运行 `codex login status`，然后启动新的 app-server 和新的线程，增加它们的启动时间，并重新发送整段对话。
- **没有用量数据** —— 此路由不报告 token 用量。
- **只支持文本** —— 每个模型都声明为只支持文本，`maxTokens` 不会传给 Codex。
- **仅限本机** —— 在执行主机上的会话不能使用此路由。
- **上下文窗口来自配置，而非读取** —— `contextWindow` 为每个模型提供该值。
- **每行一个账户条目，id 固定** —— 此路由以插件名 `llm-codex` 注册它的 Codex。配置名为 `llm-codex` 的子智能体提供方无法与它同时注册。该提供方先注册时，路由仍会回答，Host 日志会警告 Settings 在 `llm-codex` 下显示的是另一个注册，Settings 也会在路由的位置显示该提供方的 Codex；路由先注册时，该提供方的注册会失败，而这一失败只会进入日志。
- **只有 ChatGPT 登录才能运行此路由** —— 使用 API key 或任何其他方式登录时，Settings 会把此路由的条目显示为以该方式登录，并给出路由不会运行的警告和 `codex login`；在 Codex 用 ChatGPT 登录之前，每个请求都会以 `MISSING_CREDENTIAL` 失败。
- **下载体积大** —— 此 bundle 依赖 `@deepseek-ai/dsh-subagent-codex`，因此打开它时会安装 Codex 及其适用于本平台的原生二进制文件，在 Windows x64 上约 380 MB。
- **Codex 的诊断输出进入 Host** —— Codex 写到其标准错误的内容会进入 dsh Host 的标准错误，而不是聊天。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作上下文 — 点击展开</summary>

测试让此路由针对脚本化的 Codex `tests/mock-codex.ts` 运行，它作为真实进程代替包内的包装器启动；没有运行任何真实的 Codex。一个对照测试会授予每项批准，并表明脚本化的 Codex 随后会写入文件夹，而此路由从不允许这样做。图标沿用 Codex 子智能体提供方的图标。

</details>
