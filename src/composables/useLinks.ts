import { inject } from 'vue'
import { ADDRESS_RESOLUTION_KEY } from '../lib/addressResolutionContext'
import { LUKSO_TESTNET_CHAIN_ID } from '../lib/chains'

/** External links of the cards, for the chain on screen. */
export function useLinks() {
  const ctx = inject(ADDRESS_RESOLUTION_KEY, undefined)
  const isTestnet = () => ctx?.chainId.value === LUKSO_TESTNET_CHAIN_ID

  function explorerLink(path: string): string {
    const base = isTestnet()
      ? 'https://explorer.execution.testnet.lukso.network'
      : 'https://explorer.lukso.network'
    return `${base}/${path}`
  }

  function universalEverythingLink(path: string): string {
    return `https://universaleverything.io/${path}${isTestnet() ? '?network=testnet' : ''}`
  }

  return {
    explorerTxLink: (hash: unknown) => explorerLink(`tx/${hash}`),
    explorerAddressLink: (address: unknown) => explorerLink(`address/${address}`),
    profileLink: (address: string) => universalEverythingLink(address),
    assetLink: (address: string, tokenId?: string) =>
      universalEverythingLink(`asset/${address}${tokenId ? `/tokenId/${tokenId}` : ''}`),
  }
}
