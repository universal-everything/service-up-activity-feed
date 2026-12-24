import type { AddressIdentity } from './types'
import type { AddressResolutionKey as DataKey } from './addressResolutionContext'

// Copied from `@lukso/activity-sdk/address-resolution` (0.1.0-dev.0a1e0b9), which
// can no longer be installed from npm. Behaviour is unchanged; only the debug
// logging was removed.

function normalizeKey(dataKey: DataKey): string {
  return typeof dataKey === 'string'
    ? dataKey.toLowerCase()
    : `${dataKey.address.toLowerCase()}-${dataKey.tokenId}`
}

export interface AddressResolutionStoreOptions {
  chainId: number
  baseUrl: string
  fetch?: typeof fetch
  /** Max addresses per batch. Default: 100 */
  batchSize?: number
  /** Delay before sending a batch (ms). Default: 100 */
  batchDelay?: number
}

type Listener = (resolved: Record<string, AddressIdentity>) => void

/**
 * Client-side address resolution with queue-based batching.
 *
 * Components call requestResolution() for individual addresses.
 * The store batches them and calls /api/resolve in chunks.
 */
export class AddressResolutionStore {
  private _resolved: Record<string, AddressIdentity> = {}
  private _resolving = new Set<string>()
  private _queue: DataKey[] = []
  private _timer: ReturnType<typeof setTimeout> | null = null
  private _listeners = new Set<Listener>()
  private _destroyed = false

  readonly chainId: number
  readonly baseUrl: string
  readonly batchSize: number
  readonly batchDelay: number

  private readonly _fetch: typeof fetch

  constructor(options: AddressResolutionStoreOptions) {
    this.chainId = options.chainId
    this.baseUrl = options.baseUrl
    this._fetch = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.batchSize = options.batchSize ?? 100
    this.batchDelay = options.batchDelay ?? 100
  }

  /**
   * Request resolution of an address or NFT token.
   * No-op if already resolved or in-flight.
   */
  requestResolution(dataKey: DataKey): void {
    const key = normalizeKey(dataKey)

    if (this._resolved[key] || this._resolving.has(key)) return

    // Mark as in-progress (empty object) to prevent duplicate requests
    this._resolved[key] = {} as AddressIdentity

    this._queue.push(dataKey)

    if (!this._timer) {
      this._timer = setTimeout(() => this._processBatch(), this.batchDelay)
    }
  }

  /**
   * Check if an address is currently being resolved.
   */
  isResolving(dataKey: DataKey): boolean {
    return this._resolving.has(normalizeKey(dataKey))
  }

  /**
   * Get the resolved data for a key, or undefined if not resolved.
   */
  getResolved(dataKey: DataKey): AddressIdentity | undefined {
    return this._resolved[normalizeKey(dataKey)]
  }

  /**
   * Get all resolved addresses.
   */
  getAllResolved(): Record<string, AddressIdentity> {
    return { ...this._resolved }
  }

  /**
   * Subscribe to resolution updates. Returns an unsubscribe function.
   */
  subscribe(listener: Listener): () => void {
    this._listeners.add(listener)
    return () => this._listeners.delete(listener)
  }

  destroy(): void {
    this._destroyed = true
    if (this._timer) {
      clearTimeout(this._timer)
      this._timer = null
    }
    this._listeners.clear()
  }

  private async _processBatch(): Promise<void> {
    this._timer = null

    if (this._queue.length === 0 || this._destroyed) return

    const batch = this._queue.splice(0, this.batchSize)

    // Mark as resolving
    for (const dataKey of batch) {
      this._resolving.add(normalizeKey(dataKey))
    }

    try {
      const response = await this._fetch(`${this.baseUrl}/api/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          addresses: batch,
          chainId: this.chainId,
        }),
      })

      const result = await response.json()

      if (result.success && result.addresses) {
        this._resolved = { ...this._resolved, ...result.addresses }

        // Mark any missing addresses as failed (empty)
        for (const dataKey of batch) {
          const key = normalizeKey(dataKey)
          if (!result.addresses[key]) {
            this._resolved[key] = {} as AddressIdentity
          }
        }
      } else {
        // Request failed — mark all as empty
        for (const dataKey of batch) {
          this._resolved[normalizeKey(dataKey)] = {} as AddressIdentity
        }
      }
    } catch {
      for (const dataKey of batch) {
        this._resolved[normalizeKey(dataKey)] = {} as AddressIdentity
      }
    } finally {
      for (const dataKey of batch) {
        this._resolving.delete(normalizeKey(dataKey))
      }
      this._notify()
    }

    // Process remaining queue
    if (this._queue.length > 0 && !this._destroyed) {
      this._timer = setTimeout(() => this._processBatch(), this.batchDelay)
    }
  }

  private _notify(): void {
    if (this._destroyed) return
    const snapshot = { ...this._resolved }
    for (const listener of this._listeners) {
      try {
        listener(snapshot)
      } catch (err) {
        console.error('AddressResolutionStore listener error:', err)
      }
    }
  }
}
