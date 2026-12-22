import type { Transaction } from './types'
import { classifyTransaction } from './formatters'
import { transactionKey } from './displayKeys'
import {
  getTokenGroupKeys, getTokenRunSignature, TOKEN_GROUP_MAX_GAP_SECONDS,
  type TokenActivitySignature,
} from './tokenActivityGroup'

/** Cards that are shown as one group; a run of one is a normal card. */
export interface ActivityRun {
  type: string
  /** Newest first. */
  transactions: Transaction[]
  /** Set for token mints, transfers and burns that can be grouped. */
  tokenSignature?: TokenActivitySignature
}

/**
 * Collect repeated activity: cards with the same group key in the same or in
 * directly neighbouring transactions of the list. Looking at transactions rather
 * than at the next card matters because one transaction can have several cards:
 * a game move repeated ten times is a run of token moves and a run of data
 * changes, not twenty alternating cards.
 */
export function collectActivityRuns(txs: readonly Transaction[]): ActivityRun[] {
  const tokenKeys = getTokenGroupKeys(txs)
  const runs: ActivityRun[] = []
  const latest = new Map<string, { run: ActivityRun; position: number }>()
  let position = 0

  txs.forEach((tx, index) => {
    if (index > 0 && tx.transactionHash !== txs[index - 1].transactionHash) position++
    const { type } = classifyTransaction(tx)
    const tokenKey = tokenKeys.get(transactionKey(tx))
    const key = tokenKey ?? getGroupKey(tx, type)

    const previous = key ? latest.get(key) : undefined
    if (previous && position - previous.position <= 1 && (!tokenKey || isSameBurst(previous.run, tx))) {
      previous.run.transactions.push(tx)
      previous.position = position
      return
    }

    const run: ActivityRun = { type, transactions: [tx] }
    runs.push(run)
    if (key) latest.set(key, { run, position })
  })

  for (const run of runs) run.tokenSignature = getTokenRunSignature(run.transactions)
  return runs
}

function getGroupKey(tx: Transaction, type: string): string | null {
  switch (type) {
    case 'follow':
    case 'unfollow':
    case 'value_transfer':
      return type
    case 'profile_update':
      return `${type}|${(tx.to || tx.from).toLowerCase()}`
    case 'token_metadata_update':
      return `${type}|${(tx.to || '').toLowerCase()}`
    default:
      return null
  }
}

function isSameBurst(run: ActivityRun, tx: Transaction): boolean {
  const last = run.transactions[run.transactions.length - 1]
  return Math.abs(last.blockTimestamp - tx.blockTimestamp) <= TOKEN_GROUP_MAX_GAP_SECONDS
}
