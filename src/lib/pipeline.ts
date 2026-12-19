import type { Hex } from 'viem'

export interface Group<B> {
  start: number
  blobs: B[]
}

export interface Confirmed {
  indices: number[]
  gasUsed: bigint
  effectiveGasPrice: bigint
}

export interface PipelineDeps<B, F> {
  blobCount: number
  /** First blob index not yet registered on-chain. */
  next: number
  /** First nonce to use. Consecutive nonces make the chain execute the batches in order. */
  nonce: number
  /** Transactions per batch (a batch is what we send in one block interval). */
  txPerBatch: number
  /** How many batches may be waiting for inclusion at once. 1 = send, wait, send, wait. */
  maxInflight: number
  /** Minimum time between two batches, one block interval, so the average stays under the blob target. */
  paceMs: number
  takeGroup(): Promise<Group<B>>
  fees(): Promise<F>
  send(g: Group<B>, nonce: number, fees: F): Promise<Hex>
  confirm(hash: Hex): Promise<Confirmed>
  onBatch(info: { registered: number; gasPerBlob: bigint; gasPrice: bigint; spentWei: bigint }): void
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Sends batches on a block cadence without waiting for each one to be included first,
 * so the chain, not our round trips, sets the pace. Confirmations are collected in order.
 * Any failure rejects immediately; the on-chain `blobsRegistered` tells where to resume.
 */
export async function sendPipelined<B, F>(d: PipelineDeps<B, F>): Promise<number> {
  let cursor = d.next
  let registered = d.next
  let nonce = d.nonce
  let lastSend = 0
  let failure: unknown
  const inflight: Promise<void>[] = []

  // Confirmations are awaited as soon as a batch is sent, so progress is reported as it happens.
  const track = (hashes: Hex[]) => {
    const p = (async () => {
      let spentWei = 0n
      let gasPerBlob = 0n
      let gasPrice = 0n
      let reached = 0
      for (const h of hashes) {
        const c = await d.confirm(h)
        reached = Math.max(reached, c.indices[c.indices.length - 1] + 1)
        spentWei += c.gasUsed * c.effectiveGasPrice
        gasPerBlob = c.gasUsed / BigInt(c.indices.length)
        gasPrice = c.effectiveGasPrice
      }
      registered = Math.max(registered, reached)
      d.onBatch({ registered, gasPerBlob, gasPrice, spentWei })
    })()
    p.catch((e) => {
      failure ??= e // stop sending more batches behind a failed one
    })
    return p
  }

  while (cursor < d.blobCount) {
    if (failure) throw failure
    const batch: Group<B>[] = []
    for (let k = 0; k < d.txPerBatch && cursor < d.blobCount; k++) {
      const g = await d.takeGroup()
      batch.push(g)
      cursor = g.start + g.blobs.length
    }
    while (inflight.length >= Math.max(1, d.maxInflight)) await inflight.shift()!
    if (failure) throw failure
    const wait = lastSend + d.paceMs - Date.now()
    if (wait > 0) await sleep(wait)
    const fees = await d.fees()
    const hashes: Hex[] = []
    for (const g of batch) hashes.push(await d.send(g, nonce++, fees))
    lastSend = Date.now()
    inflight.push(track(hashes))
  }
  while (inflight.length) await inflight.shift()!
  return registered
}
