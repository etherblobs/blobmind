// Writes site/manifests/hegota-<name>.json: the list of transactions that carry a model's blobs on Hegotá devnet-0,
// read from the registry's BlobPosted events. The website uses it to draw one dot per blob, each linking to its transaction.
//   npm run hegota-manifest -- --model-id 2
import { mkdirSync, writeFileSync } from 'node:fs'
import { args, publicClient, registryAddress, chainId } from '../src/lib/env.js'
import { readModel, registryAbi } from '../src/lib/registry.js'

const a = args()
const modelId = BigInt(String(a['model-id'] ?? '2'))
const c = publicClient()
const reg = registryAddress()
const abi = registryAbi()
const m = await readModel(c, reg, modelId)
if (!m.blobsRegistered) throw new Error(`model ${modelId} has no registered blobs`)
console.log(`model ${modelId} ${m.name}: ${m.blobsRegistered} blobs registered`)

// Find the block range that holds this model's blobs.
let lo = Infinity, hi = 0
for (let s = 0; s < m.blobsRegistered; s += 500) {
  const refs: any[] = (await c.readContract({ address: reg, abi, functionName: 'getBlobRefs', args: [modelId, s, Math.min(500, m.blobsRegistered - s)] })) as any
  for (const r of refs) { const b = Number(r.blockNumber); if (b) { lo = Math.min(lo, b); hi = Math.max(hi, b) } }
}
console.log(`blocks ${lo} to ${hi}`)

const byTx = new Map<string, number[]>()
let step = 2000
for (let from = lo; from <= hi; ) {
  const to = Math.min(hi, from + step - 1)
  try {
    const logs: any[] = (await c.getContractEvents({ address: reg, abi, eventName: 'BlobPosted', args: { modelId }, fromBlock: BigInt(from), toBlock: BigInt(to) })) as any
    for (const l of logs) { const t = l.transactionHash as string; if (!byTx.has(t)) byTx.set(t, []); byTx.get(t)!.push(Number(l.args.index)) }
    process.stdout.write(`\r  ${Math.min(100, Math.round(((to - lo) / Math.max(1, hi - lo)) * 100))}%`)
    from = to + 1
  } catch (e) {
    if (step <= 100) throw e
    step = Math.floor(step / 2) // the RPC refused a range this wide: ask for less
  }
}
console.log()
const txs = [...byTx.entries()].map(([hash, idx]) => ({ hash, first: Math.min(...idx), count: idx.length })).sort((x, y) => x.first - y.first)
const found = txs.reduce((n, t) => n + t.count, 0)
console.log(`${txs.length} transactions carry ${found} blobs`)
if (found !== m.blobsRegistered) console.log(`WARNING: expected ${m.blobsRegistered} blobs; some are missing from the events`)

const slug = m.name.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-|-$/g, '')
mkdirSync(new URL('../site/manifests/', import.meta.url), { recursive: true })
const out = new URL(`../site/manifests/hegota-${slug}.json`, import.meta.url)
writeFileSync(out, JSON.stringify({ name: m.name, modelId: Number(modelId), registry: reg, chainId: chainId(), blobs: m.blobsRegistered, bytes: m.totalBytes.toString(), sha256: m.fileSha256, txs }) + '\n')
console.log(`wrote site/manifests/hegota-${slug}.json`)
