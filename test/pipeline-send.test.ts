import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Hex } from 'viem'
import { sendPipelined, type Group } from '../src/lib/pipeline.js'

test('pipelined sender: consecutive nonces, in-order groups, bounded in-flight batches, progress reaches the end', async () => {
  const blobCount = 50
  let nextStart = 0
  const takeGroup = async (): Promise<Group<number>> => {
    const start = nextStart
    const n = Math.min(6, blobCount - start)
    nextStart += n
    return { start, blobs: Array.from({ length: n }, (_, i) => start + i) }
  }
  const sent: { start: number; nonce: number }[] = []
  let pending = 0
  let maxPending = 0
  const sizes = new Map<Hex, Group<number>>()
  const progress: number[] = []

  const registered = await sendPipelined<number, null>({
    blobCount,
    next: 0,
    nonce: 100,
    txPerBatch: 2,
    maxInflight: 3,
    paceMs: 10,
    takeGroup,
    fees: async () => null,
    send: async (g, nonce) => {
      const h = (`0x${(sent.length + 1).toString(16).padStart(64, '0')}`) as Hex
      sent.push({ start: g.start, nonce })
      sizes.set(h, g)
      pending++
      maxPending = Math.max(maxPending, pending)
      return h
    },
    confirm: async (h) => {
      await new Promise((r) => setTimeout(r, 25)) // inclusion takes longer than the pace
      pending--
      const g = sizes.get(h)!
      return { indices: g.blobs, gasUsed: 230_000n * BigInt(g.blobs.length), effectiveGasPrice: 10_000_000n }
    },
    onBatch: (i) => progress.push(i.registered),
  })

  assert.equal(registered, blobCount)
  assert.deepEqual(sent.map((s) => s.nonce), sent.map((_, i) => 100 + i)) // consecutive nonces
  assert.deepEqual(sent.map((s) => s.start), sent.map((_, i) => i * 6)) // groups in file order
  assert.ok(maxPending > 2, 'sends overlap with confirmations') // more than one batch in flight
  assert.ok(maxPending <= 3 * 2, 'in-flight limit respected (3 batches of 2 txs)')
  assert.equal(progress[progress.length - 1], blobCount)
  assert.deepEqual(progress, [...progress].sort((a, b) => a - b)) // monotone
})
