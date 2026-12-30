---
description: "设置页的智能体 CLI 目录：在插件关闭时，把 Claude Code、Codex、Antigravity、GitHub Copilot、Grok Build、Factory Droid 和 OpenCode 连同登录状态和启用它们的组合包一起列入 `ctx.agentAccounts`。"
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-cli-catalog

[English](README.md) | 中文

## 概述

设置页可以列出官方组合包运行的每个智能体 CLI（Claude Code、Codex、Antigravity、GitHub Copilot、Grok Build、Factory Droid 和 OpenCode），连同其登录状态和启用它的组合包，即使这些组合包处于关闭状态。同一产品的插件加载后，由该插件自己的条目取代这个 CLI 的位置。检查只在设置页读取列表时运行 CLI 的只读状态命令，例如 `codex login status` 或 `copilot --version`。插件从不让 CLI 登录或退出，也从不读取凭据文件。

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

基础组合包挂载此插件，因此在每个基于它的 profile 中，设置 → 智能体账号都会列出这七个 CLI。

### 何时选用

凡是运行 [`@deepseek-ai/dsh-agent-accounts`](../agent-accounts/README.zh.md) 的地方都应保持挂载，这样用户在启用使用某个订阅 CLI 的组合包之前，就能看到哪些 CLI 已安装并已登录。只想显示已加载插件的 CLI 的组合省略这一行；设置页随后只列出提供方注册的 CLI。

### 最小配置

[基础组合包](../../bundle/base/cordis.patch.yml)在 `agent-accounts` 和它注入的 `subprocess` 服务之后挂载此插件：

```yaml
- id: agent-cli-catalog
  name: '@deepseek-ai/dsh-agent-cli-catalog'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `statusGraceMs` | `3000` | 状态命令的进程范围在各终止层级之间的宽限时间（毫秒） |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-agent-cli-catalog)是所有可接受字段的完整来源。小于 1 或大于 2147483647 的值在加载时失败。

### 每个 CLI 报告什么

每个 CLI 以 id `catalog:<cli>` 注册为候选项，顺序与下表相同。其条目带有 `candidate: true` 和 `activations`：组合包、ACP CLI 的插件行、角色（`route` 或 `subagent`），以及该组合包是否按需加载。Antigravity 没有 `route` 用途，因为它的条款禁止把它用作其他应用的模型。

| CLI | 状态命令 | 插件在哪里查找 CLI | 由谁启用 |
|---|---|---|---|
| Claude Code | `claude --setting-sources= auth status --json` | 安装在 `@deepseek-ai/dsh-llm-claude-code` 旁边的 Agent SDK 原生 CLI | `dsh-llm-claude-code`（路由）、`dsh-subagent-claude-code`（子智能体，按需） |
| Codex | `codex login status` | 绝对 `PATH` 目录中的 `codex`；在 Windows 上为 `codex.com` 或 `codex.exe`，否则为 `codex.cmd` 旁边 npm 包的原生二进制文件 | `dsh-llm-codex`（路由，按需）、`dsh-subagent-codex`（按需） |
| Antigravity | `agy login --status` | 绝对 `PATH` 目录中的 `agy` | `dsh-subagent-antigravity` |
| GitHub Copilot、Grok Build、Factory Droid、OpenCode | `<cli> --version` | [`@deepseek-ai/dsh-subagent-acp-agents`](../subagent-acp-agents/README.zh.md) 在默认配置下的查找方式 | `dsh-llm-agent-cli`，行 `llm-agent-cli-<cli>`（路由）；`dsh-subagent-acp-agents`，行 `subagent-<cli>`（子智能体） |

表中列出的是官方组合包运行的所有智能体 CLI。列入此表不代表其厂商的认可、关联或支持。

检查使用 dsh 自己的环境，不带任何插件的配置：Claude Code 不读取用户或项目设置，与模型路由的请求相同；其他 CLI 看到的是清除了凭据的父环境。ACP CLI 报告 `unverifiable`，因为 `--version` 只表明该 CLI 能启动。

### 同一产品的插件加载时

注册同一产品 CLI 的提供方（例如 Codex 子智能体提供方或 Codex 模型路由）会隐藏候选项。提供方的条目移到候选项的位置，并带上候选项的 `activations`；两个 Claude Code 插件共用 Claude Code 的位置。设置页列出时，隐藏的候选项不运行检查，但 `refresh('catalog:<cli>')` 仍会运行它。卸载提供方后候选项重新出现；卸载此插件会撤回所有候选项。`@deepseek-ai/dsh-llm-agent-cli` 和 `@deepseek-ai/dsh-llm-codex` 的模型路由不注册条目，因此只运行路由的 CLI 保留其候选项。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

插件加载时为每个 CLI 构建一个 `AgentCliCandidate`，并在自己的 effect 中通过 `ctx.agentAccounts.registerCandidate` 注册，因此缓存、检查调度以及与真实提供方的合并都归注册表所有。候选项复用 `@deepseek-ai/dsh-agent-accounts` 共享入口（`./claude-code`、`./codex`、`./antigravity`）中提供方的状态命令和解析器，以及 `@deepseek-ai/dsh-subagent-acp-agents` 的 ACP 账号、目录和查找，因此候选项与其提供方以相同方式读取相同输出。查找在每次检查时运行，从不在加载时运行，因此安装 CLI 后无需重启，下一次检查就会显示。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口、其配置，以及每个候选项的注册 |
| [`src/candidates.ts`](src/candidates.ts) | 七个候选项、它们的 activations，以及模型路由 Claude Code CLI 的查找 |
| [`src/locate.ts`](src/locate.ts) | 绝对 `PATH` 目录的搜索和 Codex 在 Windows 上的查找 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [智能体账号](../agent-accounts/README.zh.md)——运行每次状态检查并把候选项与提供方合并的 Service。
- [智能体账号设置](../../client/ui-settings-agent-accounts/README.zh.md)——基于 `agentAccounts` Remote 的设置页。
- [Codex 子智能体](../subagent-codex/README.zh.md)、[Antigravity 子智能体](../subagent-antigravity/README.zh.md)、[ACP 智能体 CLI 子智能体](../subagent-acp-agents/README.zh.md)和 [Claude Code 模型路由](../../llm/llm-claude-code/README.zh.md)——其条目取代候选项的插件。
- [智能体 CLI 模型路由](../../llm/llm-agent-cli/README.zh.md)——ACP CLI 的 `route` 用途所启用的只读模型路由。
- [子进程](../../subprocess/subprocess/README.zh.md)——解析每个可执行文件并运行每条状态命令的运行时。

-----

<a id="model-experience"></a>
## 模型体验

无，因为候选项只进入设置页读取的 `agentAccounts` Remote，不为模型运行任何内容。

#### KV Cache 影响

无；插件不向模型请求添加任何内容。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 候选项用 dsh 自己的环境检查 CLI，因此配置中设置了 `CODEX_HOME` 等变量的插件加载后可能报告不同的状态。
- 只能通过模型路由的包找到 Claude Code：没有 `@deepseek-ai/dsh-llm-claude-code` 的安装会报告 Claude Code 未安装，即使 `PATH` 中有 `claude`。
- 只在绝对 `PATH` 目录中搜索 Codex 和 Antigravity；相对条目被跳过。在 Windows 上，只以 `codex.cmd` 安装的 Codex 通过其 npm 包的原生二进制文件检查，从不通过该脚本。
- 每次读取列表，对缓存状态早于 Service 的 `statusTtlMs` 的每个可见 CLI，最多启动一个状态进程。
- ACP CLI 没有 dsh 可以运行的状态命令，因此其条目只显示该 CLI 能启动。
- 只有 Claude Code 和 Antigravity 声明了用量额度的来源。Claude Code 的额度随模型路由的请求到达，因此在路由发出第一个请求之前，候选项将其显示为待定。Antigravity 只在 CLI 已登录且用户于设置页请求时运行 `agy usage`，在 Windows 上只运行 `agy.com` 或 `agy.exe`，而其状态检查也接受 `agy.cmd`。只以 `agy.cmd` 或 `agy.bat` 安装的 Antigravity 不报告额度，并记录 `AGENT_ACCOUNT_SCRIPT_ONLY`。Codex、GitHub Copilot、Grok Build、Factory Droid 和 OpenCode 都不报告 dsh 能读取的额度：Grok Build 只在会话内通过 `/usage` 显示账号额度。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

尚未对照实际安装验证：Windows 上 Codex 二进制文件的 npm 布局（`node_modules/@openai/codex/node_modules/@openai/codex-win32-<arch>/vendor/<target>/bin/codex.exe`），以及全局 pnpm 安装能否从此包解析 `@deepseek-ai/dsh-llm-claude-code`。

</details>
