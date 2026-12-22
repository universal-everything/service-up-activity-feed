import type { DataChangedDecoded, FeedEntry } from './feedTypes'

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

/**
 * Turns the data_changed rows of a transaction into one entry per address, since
 * they come from one edit: the newest row, annotated with all changes as
 * `_dataChanges` for feedAdapter. Rows that only repeat what a transfer or mint
 * in the same transaction already shows are left out:
 *  - LSP5 received-assets bookkeeping of an address that sent or got the asset
 *  - the metadata a mint writes for the NFT it creates
 */
export function consolidateDataChanges(entries: readonly FeedEntry[]): FeedEntry[] {
  const shown = findShownTransfers(entries)
  const result: FeedEntry[] = []
  const indexByEdit = new Map<string, number>()

  for (const entry of entries) {
    if (entry.eventType !== 'data_changed') {
      result.push(entry)
      continue
    }
    if (isShownByTransfer(entry, shown)) continue

    const edit = scopedKey(entry, entry.address)
    const index = indexByEdit.get(edit)
    if (index === undefined) {
      indexByEdit.set(edit, result.push(entry) - 1)
      continue
    }
    const newest = result[index]
    const _dataChanges = [...readDataChanges(newest.decoded), entry.decoded as DataChangedDecoded]
    result[index] = { ...newest, decoded: { ...newest.decoded, _dataChanges } }
  }

  return result
}

/** All changes of an entry, newest first; a plain row has just its own. */
export function readDataChanges(decoded: FeedEntry['decoded']): DataChangedDecoded[] {
  const merged = (decoded as { _dataChanges?: DataChangedDecoded[] })?._dataChanges
  return merged ?? [(decoded ?? {}) as DataChangedDecoded]
}

interface ShownTransfers {
  /** Senders and receivers of token transfers. */
  parties: Set<string>
  /** NFT contracts that minted. */
  minting: Set<string>
  /** Minted tokens as `contract-tokenId`, and as address for ids that are contracts (e.g. Forever Moments). */
  minted: Set<string>
}

function findShownTransfers(entries: readonly FeedEntry[]): ShownTransfers {
  const shown: ShownTransfers = { parties: new Set(), minting: new Set(), minted: new Set() }
  for (const entry of entries) {
    if (entry.eventType !== 'lsp7_transfer' && entry.eventType !== 'lsp8_transfer') continue
    const { from, to, tokenId } = (entry.decoded ?? {}) as { from?: string; to?: string; tokenId?: unknown }
    if (from) shown.parties.add(scopedKey(entry, from))
    if (to) shown.parties.add(scopedKey(entry, to))
    if (entry.eventType === 'lsp8_transfer' && from === ZERO_ADDRESS) {
      shown.minting.add(scopedKey(entry, entry.address))
      shown.minted.add(scopedKey(entry, `${entry.address}-${tokenId}`))
      shown.minted.add(scopedKey(entry, `0x${String(tokenId ?? '').slice(-40)}`))
    }
  }
  return shown
}

function isShownByTransfer(entry: FeedEntry, shown: ShownTransfers): boolean {
  const key = scopedKey(entry, entry.address)
  if (entry.dataKey?.startsWith('lsp5ReceivedAssets')) return shown.parties.has(key)
  if (shown.minted.has(key)) return true
  if (entry.dataKey !== 'lsp4Metadata') return false

  const { subtype, token_id } = (entry.decoded ?? {}) as DataChangedDecoded
  if (token_id) return shown.minted.has(scopedKey(entry, token_id))
  // The indexer often leaves out the token_id of NFT metadata, but marks the
  // metadata of the collection itself, which no mint card shows
  return subtype !== 'asset_info_updated' && shown.minting.has(key)
}

function scopedKey(entry: FeedEntry, address: string): string {
  return `${entry.transactionHash}|${address}`.toLowerCase()
}
