---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-30-subagent-settlement-usage

English | [中文](2026-12-30-subagent-settlement-usage.zh.md)

## Summary

Adds optional usage, the token counts an out-of-process child's CLI reported for its run, to persisted subagent settlement notices while keeping the Session format version unchanged.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

New readers accept historical notices without usage and must not treat its absence as zero; writers include it only when the child's process reported at least one count, so in-process children, the ACP, Codex, and Antigravity runs whose CLI reports nothing, and every existing notice omit it. Older readers preserve the additional source metadata and keep using the existing kind, notice form, summary, stopReason, senderSessionId, and unchanged content; native V4 source admission validates the producer kind rather than rejecting additional attribution fields. The field is not model-visible and affects presentation only, not replay, authority, or recovery. No migration or Session version bump is required.

<a id="verification"></a>
## Verification

Coverage runs of packages/subagent/subagent, subagent-acp, subagent-codex, and subagent-antigravity without their real-product suites: 38 test files, 859 tests passed and 1 skipped. continuation-messages.spec.ts checks that a notice records the reported usage, omits it when none was reported, and keeps identical model content; run-settlement.spec.ts checks completed, cancelled, and failed settlements with and without usage and the count validation; each provider spec checks a run with and without usage. The subagent-acp-diagnostic snapshot's mock server reports no usage, so its recorded notices are unchanged.

<a id="dev-note"></a>
## Dev Note

None.
