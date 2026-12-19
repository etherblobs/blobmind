// Split a .gguf into blobs and post them to the registry, <= 6 blobs per transaction.
//
//   RPC_URL=... PRIVATE_KEY=0x... REGISTRY=0x... npx tsx scripts/upload.ts --file model.gguf --name tinyllama
//   ... --model-id 3                 resume an interrupted upload
//   ... --blobs-per-block 6          fewer blobs per block, e.g. to share the chain with a second upload
//   ... --pipeline 3                 batches in flight at once (1 = wait for each batch, the slow old behaviour)
import { stat } from 'node:fs/promises'
import { parseEventLogs } from 'viem'
import { blobCountFor } from '../src/lib/codec.js'
import { account, args, chainId, publicClient, registryAddress } from '../src/lib/env.js'
import { openRead, readPayload, sha256File } from '../src/lib/fileio.js'
import { encodeBlob } from '../src/lib/codec.js'
import { KzgPool } from '../src/lib/kzgpool.js'
import { sendPipelined } from '../src/lib/pipeline.js'
import { BlobPoster } from '../src/lib/poster.js'
import { readModel, registryAbi } from '../src/lib/registry.js'
import { MAX_BLOBS_PER_TX } from '../src/lib/constants.js'
import { encodeFunctionData, type Hex } from 'viem'
import { EcdsaSender } from '../src/lib/sender.js'

const a = args()
const file = String(a.file ?? '')
if (!file) throw new Error('--file required')
const perBlock = Number(a['blobs-per-block'] ?? 12)
const txPerBatch = Math.max(1, Math.floor(perBlock / MAX_BLOBS_PER_TX))
const pub = publicClient()
const registry = registryAddress()
const acct = account()
const poster = new BlobPoster({ pub: pub as any, account: acct, registry, chainId: chainId() })

const size = (await stat(file)).size
const blobCount = blobCountFor(size)
console.log(`${file}: ${size} bytes -> ${blobCount} blobs, ${Math.ceil(blobCount / MAX_BLOBS_PER_TX)} transactions`)
const pool = new KzgPool() // KZG proofs are the CPU bottleneck: spread them over several cores
console.log(`kzg workers: ${pool.size}`)

let modelId: bigint
if (a['model-id']) {
  modelId = BigInt(String(a['model-id']))
} else {
  const sha = await sha256File(file)
  // createModel is a plain call: it goes through the CallSender abstraction (ECDSA today, frame tx later)
  const hash = await new EcdsaSender().send(
    registry,
    encodeFunctionData({ abi: registryAbi(), functionName: 'createModel', args: [String(a.name ?? file), BigInt(size), sha, blobCount] }),
  )
  const rc = await pub.waitForTransactionReceipt({ hash })
  if (rc.status !== 'success') throw new Error('createModel reverted')
  modelId = (parseEventLogs({ abi: registryAbi(), logs: rc.logs, eventName: 'ModelCreated' }) as any[])[0].args.modelId
  console.log(`modelId=${modelId} sha256=${sha}`)
}

const m = await readModel(pub as any, registry, modelId)
if (m.owner.toLowerCase() !== acct.address.toLowerCase()) throw new Error(`model owner is ${m.owner}, not ${acct.address}`)
if (m.blobCount !== blobCount || Number(m.totalBytes) !== size) throw new Error('on-chain model does not match this file')
let next = m.blobsRegistered
console.log(`resuming at blob ${next}/${blobCount}`)

const fh = await openRead(file)
type Group = { start: number; blobs: Awaited<ReturnType<typeof pool.prepare>>[] }
const prepareGroup = async (start: number): Promise<Group> => {
  const end = Math.min(start + MAX_BLOBS_PER_TX, blobCount)
  const idx = Array.from({ length: end - start }, (_, k) => start + k)
  const blobs = await Promise.all(idx.map(async (i) => pool.prepare(encodeBlob(await readPayload(fh, i, size)))))
  return { start, blobs }
}

const t0 = Date.now()
let totalWei = 0n
// Keep several groups in preparation so the workers never wait for the chain.
const LOOKAHEAD = Number(process.env.LOOKAHEAD_GROUPS ?? 6)
const queue: Promise<Group>[] = []
let enqueueAt = next
const fill = () => {
  while (queue.length < LOOKAHEAD && enqueueAt < blobCount) {
    const g = prepareGroup(enqueueAt)
    g.catch(() => {}) // surfaced when awaited below
    queue.push(g)
    enqueueAt += MAX_BLOBS_PER_TX
  }
}
fill()
// One batch per block interval, several batches in flight: the chain sets the pace, not our round trips.
// Consecutive nonces make the chain execute them in order, which postBlobs relies on (append-only indices).
const maxInflight = Number(a.pipeline ?? 3)
await sendPipelined<Group['blobs'][number], Awaited<ReturnType<typeof poster.fees>>>({
  blobCount,
  next,
  nonce: await poster.pendingNonce(),
  txPerBatch,
  maxInflight,
  paceMs: Math.round(12_000 * ((txPerBatch * MAX_BLOBS_PER_TX) / perBlock)),
  takeGroup: async () => {
    const g = await queue.shift()!
    fill() // CPU work for later groups overlaps with network I/O
    return g
  },
  fees: () => poster.fees(),
  send: (g, n, fees) => poster.send(modelId, g.start, g.blobs, n, fees),
  confirm: async (h) => {
    const p = await poster.confirm(h)
    return { indices: p.indices, gasUsed: p.gasUsed, effectiveGasPrice: p.effectiveGasPrice }
  },
  onBatch: ({ registered, gasPerBlob, gasPrice, spentWei }) => {
    next = registered
    totalWei += spentWei
    const rate = ((registered - m.blobsRegistered) / ((Date.now() - t0) / 1000)).toFixed(2)
    console.log(
      `blobs ${registered}/${blobCount} (${((100 * registered) / blobCount).toFixed(1)}%) ${rate} blobs/s gas/blob ~${gasPerBlob} gwei=${Number(gasPrice) / 1e9} spent=${(Number(totalWei) / 1e18).toFixed(6)} ETH`,
    )
  },
})
await fh.close()
await pool.close()
const done = await readModel(pub as any, registry, modelId)
console.log(`done. status=${done.status === 2 ? 'Ready' : 'Uploading'} manifestRoot=${done.manifestRoot}`)
