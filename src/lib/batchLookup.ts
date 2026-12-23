const BATCH_WINDOW_MS = 100
/** How long an answer that can still change is kept. */
const RECHECK_AFTER_MS = 60_000

/** Fetches many keys in one request; keys without a result are left out. Throws on failure. */
type FetchBatch<T> = (keys: string[], chainId: number) => Promise<Record<string, T>>

interface Batch<T> {
  keys: string[]
  results: Promise<Record<string, T>>
}

/**
 * Turns lookups of single keys, as cards make them, into one request per batch
 * window and chain. Answers are kept, so a key is requested once however many
 * cards need it. Answers that can still change (by default: nothing found, as the
 * indexer may not know a new token yet) are kept for a minute. A failed batch
 * rejects and is not kept: the next lookup requests its keys again.
 */
export function createBatchLookup<T>(
  fetchBatch: FetchBatch<T>,
  canChange: (result: T | null) => boolean = (result) => result === null,
): (key: string, chainId: number) => Promise<T | null> {
  const answers = new Map<string, Promise<T | null>>()
  const collecting = new Map<number, Batch<T>>()

  function startBatch(chainId: number): Batch<T> {
    const keys: string[] = []
    const results = new Promise((resolve) => setTimeout(resolve, BATCH_WINDOW_MS)).then(() => {
      collecting.delete(chainId)
      return fetchBatch(keys, chainId)
    })
    const batch = { keys, results }
    collecting.set(chainId, batch)
    return batch
  }

  return (key, chainId) => {
    const id = `${chainId}|${key}`
    const known = answers.get(id)
    if (known) return known

    const batch = collecting.get(chainId) ?? startBatch(chainId)
    batch.keys.push(key)
    const answer = batch.results.then((results) => results[key] ?? null)
    answers.set(id, answer)
    answer.then(
      (result) => {
        if (canChange(result)) setTimeout(() => answers.delete(id), RECHECK_AFTER_MS)
      },
      () => answers.delete(id),
    )
    return answer
  }
}
