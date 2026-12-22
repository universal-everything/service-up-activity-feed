import type { Transaction } from './types'
import { transactionKey } from './displayKeys'
import { HYPERLANE_BRIDGE_CONTRACT, LIKES_CONTRACT } from './events'
import { classifyTransaction, isBurnAddress } from './formatters'

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

/** Token activity types that render through TransferCard and can be grouped when repeated */
export const GROUPABLE_TOKEN_TYPES = new Set([
  'token_mint',
  'nft_mint',
  'token_transfer',
  'nft_transfer',
  'token_burn',
  'nft_burn',
])

/** Max gap between two adjacent repeated actions to still count as one burst */
export const TOKEN_GROUP_MAX_GAP_SECONDS = 10 * 60

export interface TokenActivitySignature {
  type: string
  /** Minter for mints, sender for transfers and burns */
  actor: string
  /** Receiver for transfers, zero/dead address for burns, minter for mints; empty for mixed moves */
  counterparty: string
  /** Token contract; empty for mixed moves */
  contract: string
}

/** What an actor did with one token across a group */
export interface TokenMovement {
  verb: 'burned' | 'sent' | 'minted' | 'received'
  contract: string
  transactions: Transaction[]
  /** Number of different receivers (senders for received tokens) */
  receivers: number
  /** The receiver (sender for received tokens) if there is just one, else empty */
  counterparty: string
}

const MOVEMENT_VERBS: TokenMovement['verb'][] = ['burned', 'sent', 'minted', 'received']

function getArg(tx: Transaction, name: string): unknown {
  return tx.args?.find(a => a.name === name)?.value
}

function getTransferLog(tx: Transaction, mintOnly: boolean): any {
  return tx.logs?.find((l: any) =>
    l.eventName === 'Transfer' &&
    (!mintOnly || l.args?.some((a: any) => a.name === 'from' && a.value === ZERO_ADDRESS))
  )
}

function getLogArg(log: any, name: string): string {
  const value = log?.args?.find((a: any) => a.name === name)?.value
  return typeof value === 'string' ? value : ''
}

/**
 * Identity of a repeatable token action — mirrors how TransferCard picks the
 * minter/sender, receiver and token contract. Returns null when the tx should
 * never be grouped (batch transfers, likes, bridge transfers, missing data).
 */
export function getTokenActivitySignature(tx: Transaction, type: string): TokenActivitySignature | null {
  if (!GROUPABLE_TOKEN_TYPES.has(type)) return null

  const toArg = getArg(tx, 'to')
  const fromArg = getArg(tx, 'from')
  if (Array.isArray(toArg) || Array.isArray(fromArg)) return null

  const isMint = type === 'token_mint' || type === 'nft_mint'
  const transferLog = getTransferLog(tx, isMint)
  const contract = (transferLog?.address || tx.to || '').toLowerCase()
  if (!contract || contract === LIKES_CONTRACT) return null

  const to = (getLogArg(transferLog, 'to') || (typeof toArg === 'string' ? toArg : '')).toLowerCase()

  if (isMint) {
    const executed = tx.logs?.find((l: any) => l.eventName === 'Executed')
    const minter = (to || executed?.address || tx.from || '').toLowerCase()
    if (!minter) return null
    return { type, actor: minter, counterparty: minter, contract }
  }

  const sender = ((typeof fromArg === 'string' ? fromArg : '') || tx.from || '').toLowerCase()
  if (!sender || !to || to === HYPERLANE_BRIDGE_CONTRACT) return null
  return { type, actor: sender, counterparty: to, contract }
}

function getSignature(tx: Transaction): TokenActivitySignature | null {
  return getTokenActivitySignature(tx, classifyTransaction(tx).type)
}

function signatureKey({ type, actor, counterparty, contract }: TokenActivitySignature): string {
  return [type, actor, counterparty, contract].join('|')
}

/**
 * Group key per groupable token card. Token moves of one transaction (the legs
 * of a swap, a payment with its fees) belong to one action and share a key, as do
 * its NFTs of one collection moving the same way (an airdrop). Different NFT
 * activity keeps its own cards, which show the NFT.
 */
export function getTokenGroupKeys(txs: readonly Transaction[]): Map<string, string> {
  const moves = new Map<string, Map<string, string>>()
  for (const tx of txs) {
    const signature = getSignature(tx)
    if (!signature) continue
    const { type, contract } = signature
    const scope = `${tx.transactionHash}|${type.startsWith('nft_') ? `${type}|${contract}` : 'tokens'}`
    const rows = moves.get(scope) ?? new Map<string, string>()
    moves.set(scope, rows.set(transactionKey(tx), signatureKey(signature)))
  }

  const keys = new Map<string, string>()
  for (const rows of moves.values()) {
    const shared = [...new Set(rows.values())].sort().join('+')
    for (const row of rows.keys()) keys.set(row, shared)
  }
  return keys
}

/** The signature all cards of a run share, or one naming just the actor when they differ. */
export function getTokenRunSignature(txs: readonly Transaction[]): TokenActivitySignature | undefined {
  const signatures = txs.map(getSignature).filter((s): s is TokenActivitySignature => !!s)
  if (!signatures.length) return undefined
  if (new Set(signatures.map(signatureKey)).size === 1) return signatures[0]
  return { type: signatures[0].type, actor: getMainActor(txs, signatures), counterparty: '', contract: '' }
}

/** The address taking part in most moves; between equals one with a profile name. */
function getMainActor(txs: readonly Transaction[], signatures: TokenActivitySignature[]): string {
  const moves = new Map<string, number>()
  for (const { actor, counterparty } of signatures) {
    for (const address of new Set([actor, counterparty])) {
      if (!isBurnAddress(address)) moves.set(address, (moves.get(address) ?? 0) + 1)
    }
  }
  const profiles = new Set<string>()
  for (const tx of txs) {
    if (tx.fromName?.startsWith('@')) profiles.add(tx.from.toLowerCase())
    if (tx.toName?.startsWith('@')) profiles.add(String(getArg(tx, 'to')).toLowerCase())
  }
  const rank = (address: string) => (moves.get(address) ?? 0) * 2 + (profiles.has(address) ? 1 : 0)
  return [...moves.keys()].reduce((best, address) => (rank(address) > rank(best) ? address : best), signatures[0].actor)
}

/** Sum up a group from the actor's point of view; moves between others are left out. */
export function getTokenMovements(txs: readonly Transaction[], actor: string): TokenMovement[] {
  const movements = new Map<string, TokenMovement & { counterparties: Set<string> }>()
  for (const tx of txs) {
    const signature = getSignature(tx)
    if (!signature) continue
    const verb = getMovementVerb(signature, actor)
    if (!verb) continue
    const key = `${verb}|${signature.contract}`
    const movement = movements.get(key)
      ?? { verb, contract: signature.contract, transactions: [], receivers: 0, counterparty: '', counterparties: new Set() }
    movements.set(key, movement)
    movement.transactions.push(tx)
    const counterparty = verb === 'received' ? signature.actor : signature.counterparty
    movement.receivers = movement.counterparties.add(counterparty).size
    movement.counterparty = movement.receivers === 1 ? counterparty : ''
  }
  return [...movements.values()]
    .map(({ counterparties: _, ...movement }) => movement)
    .sort((a, b) => MOVEMENT_VERBS.indexOf(a.verb) - MOVEMENT_VERBS.indexOf(b.verb) || (a.contract < b.contract ? -1 : 1))
}

function getMovementVerb(signature: TokenActivitySignature, actor: string): TokenMovement['verb'] | null {
  if (signature.actor === actor) {
    if (signature.type.endsWith('_burn')) return 'burned'
    return signature.type.endsWith('_mint') ? 'minted' : 'sent'
  }
  return signature.counterparty === actor ? 'received' : null
}

/** Raw LSP7 amount of a single mint/transfer/burn, or null when unknown */
export function getRawTokenAmount(tx: Transaction, type: string): bigint | null {
  const isMint = type === 'token_mint' || type === 'nft_mint'
  const logAmount = getTransferLog(tx, isMint)?.args?.find((a: any) => a.name === 'amount')?.value
  const value = logAmount ?? getArg(tx, 'amount')
  if (value == null || value === '') return null
  try {
    return BigInt(String(value).replace(/n$/, ''))
  } catch {
    return null
  }
}
