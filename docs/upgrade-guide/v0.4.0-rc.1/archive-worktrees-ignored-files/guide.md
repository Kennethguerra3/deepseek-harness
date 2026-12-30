---
kind: upgrade-guide
description: "Archive cleanup keeps a checkout that holds files Git ignores, such as a .env file, unless ignoredFiles is set to remove."
---

# Archive cleanup keeps checkouts with ignored files

English | [中文](guide.zh.md)

## Change

When the Workspace archived a Session, the worktree service removed the checkout that Session created whenever `git status` showed it clean. `git worktree remove` deleted the files Git ignores with it, so an ignored `.env` file or local configuration was lost without a warning.

Cleanup now lists those files with `git ls-files --others --ignored --exclude-standard --directory` before it removes anything. While the new `ignoredFiles` setting is `retain`, the default, the checkout stays when the listing holds any entry other than a directory that Git lists whole under a name in `regenerableDirectories`, such as `node_modules/`. A `.env` file always counts, as does an ignored file inside a tracked directory such as `build/`. The checkout also stays when the listing exceeds `maxIgnoredPaths` (5,000 entries) or `ignoredScanTimeoutMs` (8 seconds). The cleanup settles as `retained` with `retention: { reason: 'ignored-files', sample }`, and the worktree surfaces show a warning that names up to three of those files.

You are affected when you rely on archiving to remove checkouts that hold ignored files other than build output, for example to reclaim disk space.

## Migration

1. To keep the earlier behavior, set `ignoredFiles: remove` on the worktree service in `cordis.yml`. Cleanup then lists no ignored files and removes a clean checkout with them.
2. To keep the new default while removing more build output, add the directory names your tools regenerate to `regenerableDirectories`. The list replaces the default one, so copy its entries from the [configuration catalog](../../../config-catalog.md#deepseek-aidsh-experimental-worktree) first.
3. To remove a checkout that cleanup kept, save the files you need, then run `git worktree remove --force <path>` from the source checkout.
4. To confirm the setting, archive a test Session whose worktree holds an ignored `.env` file, then read `ctx.worktrees.cleanupOf(sessionId, null)`. Under `retain` it reports `retained` with a `retention` sample of `['.env']`; under `remove` it reports `removed`.
