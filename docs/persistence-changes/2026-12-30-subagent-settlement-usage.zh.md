---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-30-subagent-settlement-usage

[English](2026-12-30-subagent-settlement-usage.md) | 中文

## 概述

为持久化的子代理结束通知新增可选的 usage，即进程外子代理的 CLI 为本次运行报告的词数；Session 格式版本保持不变。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-30-subagent-settlement-usage
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "94a23584721d6954f533e59cc2bfae47d811347e44e91efcc4e02493c4d8d13d"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "e8a790b8768242d033a7a9a0499857b6b19e9aae6ec6fc9a3ecd401e3b79816a"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "05d1403aa2e389e0b606c9305c758745598ff935ae7a6a1997bad2ff6b3ab951"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "6c9b95a90fa3bd4cd037dc0a2e0bc3167f439fcaf1ab461749e35d7110866204"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

新读取方接受没有 usage 的历史通知，且不得把缺失当作零；写入方只在子进程至少报告一个计数时写入，因此进程内子代理、CLI 未报告用量的 ACP、Codex 和 Antigravity 运行，以及所有已有通知都不含该字段。旧读取方保留额外的来源元数据，继续使用原有的 kind、通知形式、summary、stopReason、senderSessionId 和未变的内容；原生 V4 来源准入只校验生产方 kind，不会拒绝额外的归属字段。该字段对模型不可见，只影响展示，不影响回放、权限或恢复。不需要迁移，也不需要提升 Session 版本。

<a id="verification"></a>
## 验证

对 packages/subagent/subagent、subagent-acp、subagent-codex 和 subagent-antigravity 运行覆盖率测试（不含 real-product 套件）：38 个测试文件，859 个测试通过，1 个跳过。continuation-messages.spec.ts 检查通知记录已报告的 usage、未报告时省略，且模型内容不变；run-settlement.spec.ts 检查有无 usage 时的完成、取消和失败结算以及计数校验；各提供方的测试分别检查有无 usage 的运行。subagent-acp-diagnostic 快照使用的模拟服务器不报告 usage，因此其已记录的通知不变。

<a id="dev-note"></a>
## 开发备注

无。
