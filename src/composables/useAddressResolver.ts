import { inject, computed, reactive, watch } from 'vue'
import { ADDRESS_RESOLUTION_KEY } from '../lib/addressResolutionContext'
import type { AddressIdentity } from '../lib/types'
import { fetchIdentityExtras } from '../lib/api'

/**
 * Thin wrapper around the address resolution inject.
 *
 * ActivityFeed provides address resolution via Vue provide/inject (see
 * ADDRESS_RESOLUTION_KEY). This composable injects that context and exposes the
 * getIdentity() / queueResolve() API that card components use.
 */

// Global cache of tags and lsp8TokenIdFormat, shared across all composable instances
const extrasCache = reactive<Record<string, Pick<AddressIdentity, 'tags' | 'lsp8TokenIdFormat'>>>({})
const extrasFetched = new Set<string>()

function queueExtrasFetch(address: string, chainId: number) {
  const key = extrasKey(address, chainId)
  if (extrasFetched.has(key)) return
  extrasFetched.add(key)
  fetchIdentityExtras(address, chainId).then(
    (extras) => { if (extras) extrasCache[key] = extras },
    () => extrasFetched.delete(key), // Allow retry on failure
  )
}

function extrasKey(address: string, chainId: number): string {
  return `${chainId}|${address.toLowerCase()}`
}

export function useAddressResolver() {
  const ctx = inject(ADDRESS_RESOLUTION_KEY, undefined)

  // Watch for new resolved addresses and fetch their tags or token id format
  if (ctx) {
    watch(() => Object.keys(ctx.resolvedAddresses.value), (keys) => {
      for (const addr of keys) {
        const gqlType = ctx.resolvedAddresses.value[addr]?.__gqltype
        if (gqlType === 'Profile' || gqlType === 'Asset') queueExtrasFetch(addr, ctx.chainId.value)
      }
    }, { immediate: true })
  }

  function getIdentity(address: string): AddressIdentity | undefined {
    if (!ctx) return undefined
    const lower = address.toLowerCase()
    const info = ctx.resolvedAddresses.value[lower]
    if (!info) return undefined
    // EnhancedInfo is a superset of AddressIdentity (has [key: string]: unknown)
    const identity = info as unknown as AddressIdentity
    // Enrich with tags and lsp8TokenIdFormat from Envio if available
    Object.assign(identity, extrasCache[extrasKey(lower, ctx.chainId.value)])
    return identity
  }

  function queueResolve(_chainId: number, addresses: string[]) {
    if (!ctx) return
    for (const addr of addresses) {
      ctx.requestResolution(addr.toLowerCase())
    }
  }

  function resolveFromTransaction(_chainId: number, from: string, to: string) {
    queueResolve(0, [from, to])
  }

  const cache = computed(() => {
    if (!ctx) return {} as Record<string, AddressIdentity>
    // Return the raw resolved map cast to AddressIdentity
    return ctx.resolvedAddresses.value as unknown as Record<string, AddressIdentity>
  })

  return {
    getIdentity,
    queueResolve,
    resolveFromTransaction,
    cache,
  }
}
