/** The By agent grouping: requests and reported token counts per model route and per out-of-process subagent. */

import type { ReactElement } from 'react'
import type { StatsAgentRow } from './stats-contract.ts'
import { formatTokens } from './stats-format.ts'
import type { StatsTranslate } from './locales.ts'
import css from './stats.module.css'

/** Props of the By agent panel. */
export interface AgentUsagePanelProps {
  /** Element id the toggle that opens the panel controls. */
  readonly id: string
  /** Rows of the loaded window, at least one. */
  readonly agents: readonly StatsAgentRow[]
  readonly t: StatsTranslate
}

/** Text of a count nobody reported: a model route has no CLI, so only a subagent row names one. */
function missingText(agent: StatsAgentRow, t: StatsTranslate): string {
  return agent.kind === 'route' ? t('noUsage') : t('notReported')
}

/** Props of one token cell. */
interface TokenCellProps {
  readonly value: number | null
  /** Requests or runs that reported this count. */
  readonly reported: number
  /** Requests or runs of the row. */
  readonly requests: number
  readonly missing: string
  readonly t: StatsTranslate
}

/**
 * One token count, or the notice that it was not reported; a missing count never shows as zero. A sum that covers
 * only some of the row's requests says, under the number, how many reported it.
 */
function TokenCell({ value, reported, requests, missing, t }: TokenCellProps): ReactElement {
  if (value === null) return <td className={css.agentMissing}>{missing}</td>
  return (
    <td className={css.agentNumber}>
      {formatTokens(value)}
      {reported < requests ? (
        <>
          {/* Hidden from view, so copied text and screen readers do not run the number into the note. */}
          <span className={css.visuallyHidden}>, </span>
          <span className={css.agentPartial}>{t('byAgent.partial', { reported, total: requests })}</span>
        </>
      ) : null}
    </td>
  )
}

/**
 * One route or subagent row; a row without any count says so once across both token columns, and each partial sum
 * says how many requests reported it.
 */
function AgentRow({ agent, t }: { readonly agent: StatsAgentRow; readonly t: StatsTranslate }): ReactElement {
  const missing = missingText(agent, t)
  return (
    <tr>
      <th scope="row" className={css.agentName}>
        <span className={css.agentLabel}>{agent.name}</span>
        <span className={css.agentMeta}>{agent.kind === 'route' ? agent.provider : t('byAgent.subagent')}</span>
      </th>
      <td className={css.agentNumber}>{formatTokens(agent.requests)}</td>
      {agent.inputTokens === null && agent.outputTokens === null ? (
        <td colSpan={2} className={css.agentMissing}>{missing}</td>
      ) : (
        <>
          <TokenCell
            value={agent.inputTokens} reported={agent.inputReported} requests={agent.requests} missing={missing} t={t}
          />
          <TokenCell
            value={agent.outputTokens} reported={agent.outputReported} requests={agent.requests} missing={missing} t={t}
          />
        </>
      )}
    </tr>
  )
}

/**
 * Render the By agent grouping of the loaded turns, labelled as the counts each route or CLI reported rather than a
 * bill.
 * @param props - the panel id, its rows, and the locale seat.
 * @returns the labelled panel with one row per model route and per out-of-process subagent.
 */
export function AgentUsagePanel({ id, agents, t }: AgentUsagePanelProps): ReactElement {
  return (
    <section id={id} className={css.agents} aria-label={t('byAgent')}>
      <p className={css.agentsNote}>{t('byAgent.note')}</p>
      <table className={css.agentTable}>
        <thead>
          <tr>
            <th scope="col" className={css.agentHead}>{t('agentColumn')}</th>
            <th scope="col" className={css.agentHead} title={t('requestsColumn.title')}>{t('requestsColumn')}</th>
            <th scope="col" className={css.agentHead} title={t('inputColumn.title')}>{t('inputColumn')}</th>
            <th scope="col" className={css.agentHead}>{t('outputColumn')}</th>
          </tr>
        </thead>
        <tbody>
          {agents.map(agent => <AgentRow key={agent.key} agent={agent} t={t} />)}
        </tbody>
      </table>
    </section>
  )
}
