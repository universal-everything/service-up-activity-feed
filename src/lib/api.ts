import type { AddressIdentity } from './types'
import { createBatchLookup } from './batchLookup'
import { feedApiUrl } from './chains'

const ENVIO_GRAPHQL = 'https://envio.lukso-mainnet.universal.tech/v1/graphql'

/** Run a query on the indexer of a chain. Throws when it fails. */
async function queryIndexer(chainId: number, query: string): Promise<any> {
  const res = await fetch(feedApiUrl(chainId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  })
  if (!res.ok) throw new Error(`Indexer lookup failed: ${res.status}`)
  const { data } = await res.json()
  if (!data) throw new Error('Indexer lookup failed')
  return data
}

type IdentityExtras = Pick<AddressIdentity, 'tags' | 'lsp8TokenIdFormat'>

const lookupIdentityExtras = createBatchLookup<IdentityExtras>(async (addresses, chainId) => {
  const ids = JSON.stringify(addresses)
  const { Profile, Asset } = await queryIndexer(chainId, `{
    Profile(where: { id: { _in: ${ids} } }) { id tags }
    Asset(where: { id: { _in: ${ids} } }) { id lsp8TokenIdFormat }
  }`)

  const extras: Record<string, IdentityExtras> = {}
  for (const { id, tags } of Profile) {
    if (tags?.length) extras[id] = { tags }
  }
  for (const { id, lsp8TokenIdFormat } of Asset) {
    if (lsp8TokenIdFormat != null) extras[id] = { ...extras[id], lsp8TokenIdFormat }
  }
  return extras
})

/**
 * Fetch what the resolve API does not return: tags of a profile and
 * lsp8TokenIdFormat of an asset. Null without either. Rejects on failure.
 */
export function fetchIdentityExtras(address: string, chainId: number): Promise<IdentityExtras | null> {
  return lookupIdentityExtras(address.toLowerCase(), chainId)
}

export interface TokenAsset {
  src: string
  url?: string
  fileType?: string
}

type TokenName = Partial<AddressIdentity> & { assets?: TokenAsset[] }

// Asset has the names of token contracts, Token those of single tokens that are
// contracts themselves (e.g. Forever Moments).
const lookupTokenName = createBatchLookup<TokenName>(async (addresses, chainId) => {
  const ids = JSON.stringify(addresses)
  const { Asset, Token } = await queryIndexer(chainId, `{
    Asset(where: { id: { _in: ${ids} } }) {
      id
      name
      description
      assets { src url fileType }
    }
    Token(where: { asset_id: { _in: ${ids} } }, distinct_on: asset_id) {
      asset_id
      name
      description
      lsp4TokenName
      assets { src url fileType }
    }
  }`)

  const names: Record<string, TokenName> = {}
  for (const asset of Asset) {
    if (!asset.name) continue
    names[asset.id] = {
      address: asset.id,
      lsp4TokenName: asset.name,
      description: asset.description || undefined,
      assets: asset.assets || undefined,
    }
  }
  // Token goes last as it wins (has individual moment/token names)
  for (const token of Token) {
    if (!token.name && !token.lsp4TokenName) continue
    names[token.asset_id] = {
      address: token.asset_id,
      name: token.name || undefined,
      lsp4TokenName: token.lsp4TokenName || undefined,
      description: token.description || undefined,
      assets: token.assets || undefined,
    }
  }
  return names
})

/**
 * Fetch token name from the Envio indexer, or null if there is none or on failure.
 * Only returns the name — images come from the resolve API.
 */
export function fetchTokenName(address: string, chainId: number): Promise<TokenName | null> {
  return lookupTokenName(address.toLowerCase(), chainId).catch(() => null)
}

/**
 * Fetch FM moment by block number from Envio indexer.
 * Matches the created moment to the transaction's block.
 */
export async function fetchFMomentByBlock(
  collectionAddress: string,
  blockNumber: number
): Promise<{ asset_id: string; name: string; lsp4TokenName: string } | null> {
  try {
    const lower = collectionAddress.toLowerCase()
    const query = `{
      Token(
        where: {
          lsp8ReferenceContract_id: { _eq: "${lower}" }
          createdBlockNumber: { _eq: ${blockNumber} }
        }
        limit: 1
      ) {
        asset_id
        name
        lsp4TokenName
      }
    }`

    const res = await fetch(ENVIO_GRAPHQL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    })
    if (!res.ok) return null
    const data = await res.json()
    const tokens = data.data?.Token
    return tokens?.length ? tokens[0] : null
  } catch {
    return null
  }
}

interface TokenIdMetadata {
  images: Array<{ src: string; width: number | null; height: number | null }>
  icons: Array<{ src: string; width: number | null; height: number | null }>
  name: string | null
  assetId: string | null
  assets: TokenAsset[]
}

const lookupTokenIdMetadata = createBatchLookup<TokenIdMetadata>(async (keys, chainId) => {
  const tokens = keys.map((key) => {
    const [collection, tokenId] = JSON.parse(key)
    return `{
      lsp8ReferenceContract_id: { _eq: ${JSON.stringify(collection)} }
      tokenId: { _eq: ${JSON.stringify(tokenId)} }
    }`
  })
  const { Token } = await queryIndexer(chainId, `{
    Token(where: { _or: [${tokens.join(', ')}] }) {
      lsp8ReferenceContract_id
      tokenId
      asset_id
      name
      images { src width height }
      icons { src width height }
      assets { src url fileType }
    }
  }`)
  return Object.fromEntries(Token.map((token: any) => [
    JSON.stringify([token.lsp8ReferenceContract_id, token.tokenId]),
    {
      images: token.images || [],
      icons: token.icons || [],
      name: token.name || null,
      assetId: token.asset_id || null,
      assets: token.assets || [],
    },
  ]))
}, (token) => !token?.images.length) // the indexer reads a new token's images a bit later

/**
 * Fetch per-token metadata (images, name) from the Envio indexer.
 * For LSP8 collections, each tokenId can have its own metadata set via setDataForTokenId.
 *
 * @param collectionAddress - The LSP8 collection contract address
 * @param tokenId - The raw bytes32 tokenId (0x-prefixed)
 * @returns Token images and name, or null if not found
 */
export function fetchTokenIdMetadata(
  collectionAddress: string,
  tokenId: string,
  chainId: number,
): Promise<TokenIdMetadata | null> {
  const key = JSON.stringify([collectionAddress.toLowerCase(), tokenId.toLowerCase()])
  return lookupTokenIdMetadata(key, chainId).catch(() => null)
}

const LIKES_CONTRACT = '0x403bfd53617555295347e0f7725cfda480ab801e'

const lookupLikesBalance = createBatchLookup<string>(async (addresses, chainId) => {
  const { Hold } = await queryIndexer(chainId, `{
    Hold(where: {
      asset_id: { _eq: "${LIKES_CONTRACT}" }
      profile_id: { _in: ${JSON.stringify(addresses)} }
    }) {
      profile_id
      balance
    }
  }`)
  return Object.fromEntries(Hold.map((hold: any) => [hold.profile_id, hold.balance]))
}, () => true)

/**
 * Fetch LIKES token balance for an address from Envio indexer.
 * Returns formatted whole number (decimals=18).
 */
export async function fetchLikesBalance(address: string, chainId: number): Promise<string | null> {
  try {
    const balance = await lookupLikesBalance(address.toLowerCase(), chainId)
    return (BigInt(balance ?? 0) / 10n ** 18n).toLocaleString()
  } catch {
    return null
  }
}
