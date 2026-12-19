// Split a .gguf into blobs and post them to the registry, <= 6 blobs per transaction.
//
//   RPC_URL=... PRIVATE_KEY=0x... REGISTRY=0x... npx tsx scripts/upload.ts --file model.gguf --name tinyllama
//   ... --model-id 3                 resume an interrupted upload
//   ... --blobs-per-block 18         3 full transactions per block (default 12 = stays under the 14 target)
import { stat } from 'node:fs/promises'
import { parseEventLogs } from 'viem'
import { blobCountFor } from '../src/lib/codec.js'
import { account, args, chainId, publicClient, registryAddress } from '../src/lib/env.js'
import { openRead, readPayload, sha256File } from '../src/lib/fileio.js'
import { encodeBlob } from '../src/lib/codec.js'
import { KzgPool } from '../src/lib/kzgpool.js'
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
let nonce = await poster.pendingNonce()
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
while (next < blobCount) {
  // 1. take the already prepared groups for this block
  const batch: Group[] = []
  let cursor = next
  for (let k = 0; k < txPerBatch && cursor < blobCount; k++) {
    const g = await queue.shift()!
    batch.push(g)
    cursor = g.start + g.blobs.length
    fill() // 2. CPU work for later groups overlaps with network I/O
  }
  const fees = await poster.fees()
  const hashes: Hex[] = []
  for (const g of batch) hashes.push(await poster.send(modelId, g.start, g.blobs, nonce++, fees))
  // consecutive nonces => the chain includes them in order, which postBlobs relies on (append-only indices)
  let gasLine = ''
  let spentWei = 0n
  for (const h of hashes) {
    const p = await poster.confirm(h)
    next = Math.max(next, p.indices[p.indices.length - 1] + 1)
    spentWei += p.gasUsed * p.effectiveGasPrice
    gasLine = ` gas/blob ~${p.gasUsed / BigInt(p.indices.length)} gwei=${Number(p.effectiveGasPrice) / 1e9}`
  }
  const rate = (next / ((Date.now() - t0) / 1000)).toFixed(2)
  totalWei += spentWei
  console.log(`blobs ${next}/${blobCount} (${((100 * next) / blobCount).toFixed(1)}%) ${rate} blobs/s${gasLine} spent=${(Number(totalWei) / 1e18).toFixed(6)} ETH`)
}
await fh.close()
await pool.close()
const done = await readModel(pub as any, registry, modelId)
console.log(`done. status=${done.status === 2 ? 'Ready' : 'Uploading'} manifestRoot=${done.manifestRoot}`)
