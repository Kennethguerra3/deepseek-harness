---
kind: upgrade-guide
description: "除非 ignoredFiles 设为 remove，归档清理会保留含有 Git 忽略文件（如 .env 文件）的检出目录。"
---

# 归档清理保留含有被忽略文件的检出目录

[English](guide.md) | 中文

## 变更

Workspace 归档某个 Session 时，只要 `git status` 显示该 Session 创建的检出目录是干净的，worktree 服务就会删除它。`git worktree remove` 会连同目录删除 Git 忽略的文件，因此被忽略的 `.env` 文件或本地配置会在没有任何提示的情况下丢失。

现在清理在删除之前先用 `git ls-files --others --ignored --exclude-standard --directory` 列出这些文件。新设置 `ignoredFiles` 为默认值 `retain` 时，只要列表中有任一条目不是 Git 整体列出且名称在 `regenerableDirectories` 中的目录（如 `node_modules/`），检出目录就会保留。`.env` 文件总会计入，位于已跟踪目录（如 `build/`）中的被忽略文件也会计入。列表超过 `maxIgnoredPaths`（5,000 条）或 `ignoredScanTimeoutMs`（8 秒）时，检出目录同样保留。这类清理以 `retained` 结束，并带有 `retention: { reason: 'ignored-files', sample }`，工作树界面会显示一条警告，最多列出其中三个文件。

依赖归档来删除含有构建产物以外的被忽略文件的检出目录（例如为了回收磁盘空间）的用户会受影响。

## 迁移

1. 要保留原行为，在 `cordis.yml` 中为 worktree 服务设置 `ignoredFiles: remove`。清理随后不再列出被忽略的文件，会连同这些文件删除干净的检出目录。
2. 要保留新的默认行为，同时删除更多构建产物，把工具会重新生成的目录名加入 `regenerableDirectories`。该列表会替换默认列表，因此请先从[配置目录](../../../config-catalog.zh.md#deepseek-aidsh-experimental-worktree)复制其中的条目。
3. 要删除清理保留下来的检出目录，先保存需要的文件，再在源检出目录中运行 `git worktree remove --force <path>`。
4. 要确认设置生效，归档一个其工作树中有被忽略 `.env` 文件的测试 Session，再读取 `ctx.worktrees.cleanupOf(sessionId, null)`。`retain` 下它报告 `retained`，`retention` 的 sample 为 `['.env']`；`remove` 下它报告 `removed`。
