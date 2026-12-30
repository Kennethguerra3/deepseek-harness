---
description: "Host Service `ctx.agentAccounts`：产品子智能体提供方和基于智能体 CLI 的模型路由注册自己启动的厂商 CLI，Service 通过为每个 CLI 运行一条固定的只读命令读取其状态，设置页显示结果；运行失败且 CLI 报告未登录时，提供方用登录命令解释这次失败。"
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-accounts

[English](README.md) | 中文

## 概述

产品子智能体提供方和基于智能体 CLI 的模型路由运行的厂商 CLI 各自保管登录。它们各自把自己的 CLI 注册到 `ctx.agentAccounts`，它运行 CLI 的只读状态命令（例如 `claude auth status --json` 或 `codex login status`），只保留状态、登录方式和套餐名。设置页为每个 CLI 显示一张卡片。运行从不等待检查：运行失败且随后的检查报告未登录时，提供方报告 `AGENT_ACCOUNT_SIGNED_OUT` 和登录命令。Service 从不让 CLI 登录或退出，也从不读取凭据文件。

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

产品子智能体提供方或模型路由以可选方式注入 `agentAccounts` 并注册一次自己的 CLI；注册持续到插件卸载，或插件释放返回的句柄。

### 何时选用

CLI 自己让用户登录并保管凭据、dsh 只能询问它是否已登录的子智能体提供方或模型路由，应在此注册。[Claude Code](../subagent-claude-code/README.zh.md)、[Codex](../subagent-codex/README.zh.md)、[Antigravity](../subagent-antigravity/README.zh.md) 和 [ACP 智能体 CLI](../subagent-acp-agents/README.zh.md) 提供方以及 [Claude Code](../../llm/llm-claude-code/README.zh.md)、[Codex](../../llm/llm-codex/README.zh.md) 和[智能体 CLI](../../llm/llm-agent-cli/README.zh.md) 模型路由都是如此；每条路由都以它的插件名注册，也就是目录中该路由的启用项所打开的行。两个 Claude Code 插件都用 `@deepseek-ai/dsh-agent-accounts/claude-code` 入口中的 `ClaudeCodeAccount` 构建注册，它按 Agent SDK 的顺序解析可执行文件并解析 `claude auth status --json`；`claudeCodeExecutable(import.meta.url)` 从调用方所在的包解析 SDK。`./codex` 和 `./antigravity` 入口包含 Codex 和 Antigravity 提供方与目录共享的状态参数、登录命令和解析器。还要执行账号操作（例如从页面发起登录流程）的 CLI 应用插件改用 [`@deepseek-ai/dsh-cli-account`](../../connector/cli-account/README.zh.md)。

### 最小配置

[基础组合包](../../bundle/base/cordis.patch.yml)在每个基于它的 profile 中加载此 Service，与它注入的 `subprocess` 服务并列：

```yaml
- id: agent-accounts
  name: '@deepseek-ai/dsh-agent-accounts'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `statusTtlMs` | `60000` | 一个状态可回答设置页 `list()` 的时长，过后再次运行命令；`0` 表示每次读取都运行。`refresh(id)` 和失败的运行总是重新运行命令 |
| `statusTimeoutMs` | `15000` | 一次状态检查的截止时间（毫秒），包括查找 CLI、其状态命令以及进程范围的退出；到期仍未结束的检查被停止，并报告 `unknown` |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-agent-accounts)列出所有可接受字段。低于最小值或高于 2147483647 的值会在加载时失败。

### 注册 CLI

提供方在可选的 `ctx.inject` 中注册，因此在没有此 Service 的组合里也能加载：

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { AgentCliAccountHandle, AgentCliAccountProvider } from '@deepseek-ai/dsh-agent-accounts'

// The provider's own account class; the contract follows this example.
declare const VendorAccount: new () => AgentCliAccountProvider

export function apply(ctx: Context): void {
  let account: AgentCliAccountHandle | undefined
  ctx.inject(['agentAccounts'], (scope) => {
    scope.effect(() => {
      const handle = scope.agentAccounts.register(new VendorAccount())
      account = handle
      return () => {
        account = undefined
        handle.dispose()
      }
    }, 'vendor: agent account')
  })
  // After the product fails to start or fails a run:
  // throw await account?.explainFailure(error, error.message, request.signal) ?? error
}
```

注册的对象实现 `AgentCliAccountProvider`，其 `id` 为 `AgentCliId`：

- `id` 是启动该 CLI 的插件实例名称：子智能体提供方名称，或 Claude Code 模型路由的 `llm-claude-code`。它必须唯一；以同一 `id` 再次注册会抛出 `AGENT_ACCOUNT_DUPLICATE`。Claude Code 子智能体和 Claude Code 模型路由使用不同的 id，各有一张卡片，因为它们各自以自己的可执行文件和环境运行该 CLI，使用的登录可能不同。
- `product` 和 `loginCommand` 是设置页显示的内容，例如 `Claude Code` 和 `claude auth login`。Host 从不运行 `loginCommand`。
- `configDirVariable` 是移动 CLI 配置文件夹（登录信息所在处）的变量名（`CLAUDE_CONFIG_DIR` 或 `CODEX_HOME`）。`customConfigDir` 表示提供方的运行环境是否设置了它。设置页只收到变量名和这个布尔值，从不收到文件夹路径，并提示用户在该变量取相同值的终端中登录。
- `statusCommand()` 返回固定的 argv、提供方自己的环境变量条目和终止宽限时间。Service 把这些条目叠加在 subprocess 服务已清除凭据的父进程环境之上，与提供方的运行完全相同，因此状态描述的正是一次运行会使用的登录；值为 `undefined` 的条目会移除提供方的运行不继承的父进程变量。它可以是异步的，因此提供方可以像运行时那样查找可执行文件。CLI 未安装时返回 `undefined`，状态报告为 `not-installed`。
- `readStatus(output)` 把结束的命令归类为 `signed-in`（可带 `method` 和 `plan`）、`signed-out`、`unverifiable` 或 `unknown`，并且只用它识别的字段构造结果。`unverifiable` 用于对状态命令有响应、但没有命令能报告登录的 CLI，例如只被询问版本的 CLI。
- `quota` 存在时，说明订阅用量额度的来源：插件从自己的请求中读取额度并用 `handle.reportQuota(window)` 逐个报告时为 `{ kind: 'requests' }`；由输出额度的只读命令提供时为 `{ kind: 'command', command, read }`。下文“用量额度”一节说明这两种来源。

`handle.explainFailure(cause, detail, signal)` 用于已经失败的运行。它等待一次在调用之后开始的状态检查，从不使用缓存的状态或已在运行的检查；只有这次检查报告 `signed-out` 时，它才返回带 `AGENT_ACCOUNT_SIGNED_OUT` 的 `AgentAccountError`，其 cause 为 `cause`，消息写明产品名和 `loginCommand`，并以 `detail` 结尾。状态为其他任何值、`dispose()` 之后，或 `signal` 先中止时，它返回 `undefined`，提供方保留原来的失败。提供方只对产品本身的失败调用它，不对无效输入、取消，或类别已排除未登录原因的失败（例如轮次上限）调用。`detail` 会到达模型，因此只包含可安全展示给模型的文本。成功的运行从不触发检查，因此误判可用配置的状态无法阻止运行。

### 注册候选项

`registerCandidate(candidate)` 列出插件会运行、但尚无已加载插件注册的 CLI。`AgentCliCandidate` 是带 `activations` 的 `AgentCliAccountProvider`，每个 activation 写明运行该 CLI 的 `bundle`、组合包运行多个 CLI 时的插件 `row`、`role`（`route` 或 `subagent`），以及该组合包是否 `onDemand` 加载。该调用返回一个释放函数而不是句柄，因为候选项不启动任何需要解释其失败的运行。`id` 已被占用或另一个候选项有相同 `product` 时，它抛出 `AGENT_ACCOUNT_DUPLICATE`。[`@deepseek-ai/dsh-agent-cli-catalog`](../agent-cli-catalog/README.zh.md) 为官方组合包运行的每个 CLI 注册一个候选项。

### 状态检查

一次检查运行命令时忽略 `stdin`，以用户主目录为工作目录，并把两路输出各收集至多 64 KiB。因此状态描述的是从主目录、以提供方环境看到的登录，可能与自带凭据的项目不同。在 `.claude/settings*.json` 中配置了 `env.ANTHROPIC_API_KEY`、`apiKeyHelper` 或 Bedrock 的 Claude Code 项目，或带自有密钥且未执行 `codex login` 的 Codex `model_provider`，运行正常，卡片却显示**未登录**。

每个 CLI 至多运行一次检查，并至多再排队一次。`list()` 加入其中任意一次，或用比 `statusTtlMs` 更新的状态作答。`refresh(id)` 和 `explainFailure` 需要在调用之后开始的检查，因此它们加入已排队的那一次，或在运行中的检查之后排队一次。命令无法启动、查找与命令未在 `statusTimeoutMs` 之前结束、因信号结束或输出超过 64 KiB 时，检查报告 `unknown` 并记录一条警告，其中带 CLI 的 id 和原因（`spawn`、`timeout`、`signal` 或 `too-large`）；因卸载而结束的检查报告 `unknown`，但不记录警告。提供方方法抛出时也报告 `unknown`。`statusCommand()` 返回 `undefined` 时，检查报告 `not-installed`，不启动进程，也不记录警告。关于错误的警告只给出错误的 `code`，例如 `spawn (ENOENT)`，从不给出其消息，因为消息可能引用本地路径。命令输出从不进入日志、Remote 或错误消息。

### 用量额度

Service 保存订阅的用量额度：CLI 随请求报告的额度，或用户在设置页运行的只读用量命令输出的额度。`AgentQuotaWindow` 只包含数字和固定词：周期（`five-hour`、`weekly`、`weekly-model` 或 `other`）、0 到 1 之间的已用比例 `used`、重置时间 `resetsAt`、`state`（`ok`、`warning` 或 `reached`）以及 `observedAt`。Service 只复制这些字段，因此提供方附加的其他内容都不会到达设置页。

- `requests` 来源在请求返回额度时用 `handle.reportQuota(window)` 报告一个窗口。同一周期的新报告替换旧报告；不是 `reached` 的新报告还会丢弃所有没有 `resetsAt` 的旧窗口，否则这些窗口永远不会过期。来源不是 `requests` 的注册所报告的窗口，以及 `dispose()` 之后的报告，Service 都会忽略。
- `command` 来源只在用户调用 `refreshQuota(id)` 时运行，从不按计划运行，也不在 `list()` 时运行，而且只在条目状态（按 `list()` 的读取）为 `signed-in` 时运行。它沿用状态检查的限制：相同的截止时间、输出上限、主目录和关闭的 `stdin`。`read(output, observedAt)` 返回它识别的窗口；没有窗口、找不到可执行文件或运行失败时报告 `unreported`。失败会记录 `agentAccounts: <id> usage limit check failed: <reason>`，原因与状态检查相同；查找时抛出 `HarnessError`（例如 CLI 在 Windows 上只以脚本形式安装时的 `AGENT_ACCOUNT_SCRIPT_ONLY`）会记录 `check (<code>)`。
- 没有来源的注册显示其产品候选项的来源。候选项为 `command` 来源时，它显示该命令的报告，因为该命令以 dsh 自己的环境运行。候选项为 `requests` 来源时，它显示自己的报告，该报告一直为 `pending`：它的请求不报告额度，而且其他插件的请求可能使用另一个登录。

CLI 不报告用量额度时，条目没有 `quota`。否则其 `report` 在第一次报告之前为 `pending`，之后为带有 `resetsAt` 尚未到达的窗口的 `reported`，或为 `unreported`。所有窗口都已重置的报告重新变为 `pending`。这些窗口只存在于 Service 的内存中，Host 重启后重新开始。

### `agentAccounts` Remote

`list()` 返回 `AgentAccountsView`，即按注册顺序排列的每个已注册 CLI 及其状态。存在同一 `product` 的注册时，候选项被隐藏，每个这样的注册都占据候选项的位置；来自候选项的条目带有 `candidate: true`，只要注册了同一产品的候选项，条目就带有 `activations`。`refresh(id)` 重新运行一个 CLI 的命令（隐藏的候选项也可以），并返回其 `AgentAccountEntry`。`refreshQuota(id)` 运行条目所显示的用量命令，已有一次在运行时加入它，并返回该条目；条目没有用量命令时抛出 `AGENT_ACCOUNT_NO_QUOTA_COMMAND`，条目状态不是 `signed-in` 时抛出 `AGENT_ACCOUNT_QUOTA_NEEDS_SIGN_IN`。三者都只限所有者。通过二维码、配对或令牌链接登录的浏览器是所有者，因此可以读取并刷新状态；[liveshare](../../experimental/liveshare/README.zh.md) 查看者会被拒绝。[`@deepseek-ai/dsh-client-ui-settings-agent-accounts`](../../client/ui-settings-agent-accounts/README.zh.md) 在设置页中显示它们，并在模型页面的 Claude Code 模型路由卡片上显示 `llm-claude-code` 条目。注册变化时该 Remote 不发送事件；Host 报告插件或模型适配器变化时，设置页会再次读取列表。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

Service 拥有每个注册的缓存状态、为它运行的那一次检查和排在其后的那一次检查；提供方拥有命令及其输出的含义。每次结束的检查都会替换缓存的状态，排队的检查在运行中的检查结束后开始。`dispose` 移除注册，Service 卸载时其生命周期信号会中止所有运行中的检查。只有在每次检查都已结束、每个进程范围（包括超过截止时间仍存活的）都已退出之后，卸载才完成；此后请求的检查不会启动进程。一次检查通过 `ctx.subprocess` 启动进程，并带有 `@deepseek-ai/dsh-timeout` 的 `deadline`；它等待 `done`，终止进程范围，并在同一截止时间内等待其退出，然后才读取收集的输出；截止时进程范围仍存活则报告 `timeout`，其终止过程继续进行。调用方的信号中止时，`explainFailure` 停止等待，而它加入的检查仍会完成并更新缓存。缓存是否新鲜通过比较 `Date.now()` 与检查开始的时间判断；两次读取之间不运行计时器。候选项与提供方共用一个映射；`list()` 每次读取时按 `product` 合并它们，因此隐藏的候选项不运行检查。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | `ctx.agentAccounts` Service、其配置、`register` 和 `registerCandidate`、运行中和排队的检查、用量额度，以及 `list`、`refresh` 和 `refreshQuota` Remote 方法 |
| [`src/status-command.ts`](src/status-command.ts) | 通过 subprocess 服务运行的一条有上限的状态命令 |
| [`src/claude-code.ts`](src/claude-code.ts) | `./claude-code` 入口：Claude Code CLI 的注册、按 SDK 顺序解析可执行文件与 `auth status --json` 解析 |
| [`src/codex.ts`](src/codex.ts) | `./codex` 入口：`codex login status` 及其解析，以及环境是否设置了 `CODEX_HOME` |
| [`src/antigravity.ts`](src/antigravity.ts) | `./antigravity` 入口：`agy login --status` 和 `agy usage` 及其解析 |
| [`src/error.ts`](src/error.ts) | `AgentAccountError` 及其错误码 |
| [`src/types.ts`](src/types.ts) | 与设置页共享的提供方、状态、条目、视图和句柄类型 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [子智能体包](../README.zh.md)——此包与产品提供方所属的分组。
- [Claude Code 子智能体](../subagent-claude-code/README.zh.md)、[Codex 子智能体](../subagent-codex/README.zh.md)、[Antigravity 子智能体](../subagent-antigravity/README.zh.md)、[ACP 智能体 CLI 子智能体](../subagent-acp-agents/README.zh.md)以及 [Claude Code](../../llm/llm-claude-code/README.zh.md)、[Codex](../../llm/llm-codex/README.zh.md) 和[智能体 CLI](../../llm/llm-agent-cli/README.zh.md) 模型路由——注册自己 CLI 的插件。
- [智能体账号设置](../../client/ui-settings-agent-accounts/README.zh.md)——基于 `agentAccounts` Remote 的设置页。
- [智能体 CLI 目录](../agent-cli-catalog/README.zh.md)——为处于关闭状态的官方组合包的 CLI 提供候选项。
- [Subprocess](../../subprocess/subprocess/README.zh.md)——启动每条状态命令并清除其父进程环境的运行时。
- [CLI 账号](../../connector/cli-account/README.zh.md)——供在插件页执行账号操作的 CLI 应用插件使用的 Service。

-----

<a id="model-experience"></a>
## 模型体验

### 未登录导致的失败

#### 模型看到什么

Claude Code 或 Codex 的运行失败、且随后的检查报告其 CLI 未登录时，提供方报告以下文本。产品启动时的失败以委派工具的错误结果到达模型，取代启动失败。已开始的运行内部的失败出现在完成通知中：运行的诊断以该文本开头，后面是提供方自己的失败事实。两种情况下，原来失败的安全文本都跟在登录文本之后，因为失败可能另有原因。`<product>`、`<login command>` 和 `<variable>` 来自注册，例如 `Claude Code`、`claude auth login` 和 `CLAUDE_CONFIG_DIR`；只有提供方的运行环境设置了该变量时才出现关于该变量的那一句。该文本把登录留给用户，因为登录会打开交互式浏览器流程。Service 不向模型请求添加其他内容。

##### 工具错误结果

```markdown
Error: <product> is not signed in. Ask the user to sign in with `<login command>` in a terminal; do not run it yourself. Subagent runs have `<variable>` set, so the sign-in must use the same value.
<startup failure>
```

##### 完成通知中的诊断

```markdown
<product> is not signed in. Ask the user to sign in with `<login command>` in a terminal; do not run it yourself.
<provider failure facts>
```

#### Token 影响

失败运行的一条工具结果或完成通知中失败文本之前约 30 个 token，带变量那句时约 45 个。成功的运行不增加任何内容。

#### KV Cache 影响

无；该文本属于追加到父级历史中的一条工具结果或完成通知，与它解释的失败相同。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 状态从主目录读取，因此用自身设置提供凭据的项目可能显示**未登录**，而它的运行正常。这样的运行若因其他原因失败而主目录未登录，失败仍会报告为未登录；原来的失败保留为错误的 `cause`，其安全文本跟在登录文本之后。产品指明了无关原因时，提供方跳过检查：对 Claude Code 是上限；对 Codex 是上限、服务错误、内容策略或沙箱。
- 失败的运行要等待一次状态检查（至多 `statusTimeoutMs`，排在运行中的检查之后时约为两倍）才报告失败。
- `claude auth status` 会在 Claude Code 配置目录中写入 `.claude.json` 和 `backups/` 目录，与该 CLI 的任何一次运行一样；Service 无法阻止。
- `codex login status` 只输出一行，其措辞随 Codex 版本变化；提供方不识别的行会报告 `unknown`，失败的运行随后保留原来的失败。
- 两种已分类方式以外的登录方式（例如 Claude Code 的云服务商）显示为已登录但没有方式。
- Claude Code 可执行文件按 Agent SDK 的顺序解析：在 Linux 上，Node 未报告 glibc 运行时版本时 musl 优先于 glibc，否则 glibc 优先，因此同时装有两种变体时报告的是运行会启动的那一个。
- Service 无法让 CLI 登录或退出；设置页只显示要在终端运行的命令。
- 没有[智能体 CLI 目录](../agent-cli-catalog/README.zh.md)且没有插件注册 CLI 时，设置页显示空页面，并提供启用 Claude Code 模型路由和打开插件页的操作。基础组合包挂载了该目录，因此其 profile 会列出目录中的 CLI。
- `agy usage` 没有文档化的输出示例。其解析器只读取恰好包含一个百分比且不含 `used`、`usage`、`consumed` 或 `utilization` 任一词的行，把它当作剩余比例，并忽略该行的周期和重置时间，因此 Antigravity 的窗口总是 `other` 且没有 `resetsAt`。无法识别的格式报告 `unreported`。
- Claude Code 子智能体提供方不报告用量额度，因此其条目显示 Claude Code 候选项的 `requests` 来源，报告一直为 `pending`。
- 即使使用同一登录，Claude Code 模型路由和 Claude Code 子智能体也显示两张卡片并各自运行检查；路由的卡片标题为 **Claude Code（订阅）**。Claude Code 子智能体提供方会拒绝名称 `llm-claude-code`，因为它是该路由的 id。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
