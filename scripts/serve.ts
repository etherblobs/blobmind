// Inference worker. Pulls the model out of blobs (cached), starts llama.cpp, then serves PromptSubmitted events.
//
//   RPC_URL BEACON_URL PRIVATE_KEY REGISTRY  npx tsx scripts/serve.ts --model-id 1 [--cache ./cache] [--from-block N]
//   LLAMA_URL=http://127.0.0.1:8080  attach to a running llama-server instead of spawning one
//   LLAMA_SERVER_BIN=/path/to/llama-server
//   --echo                           dry run without a model runtime
//
// The PRIVATE_KEY account must be the model owner or have been allowed with setWorker().
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { encodeFunctionData, hexToBytes, bytesToHex, type Hex } from 'viem'
import { assembleModel } from '../src/lib/assemble.js'
import { BeaconClient } from '../src/lib/beacon.js'
import { args, need, publicClient, registryAddress } from '../src/lib/env.js'
import { sha256File } from '../src/lib/fileio.js'
import { EchoBackend, LlamaServerBackend, truncateUtf8, type InferenceBackend } from '../src/lib/inference.js'
import { readModel, readRefs, registryAbi } from '../src/lib/registry.js'
import { EcdsaSender } from '../src/lib/sender.js'

const a = args()
const modelId = BigInt(String(a['model-id'] ?? '1'))
const cache = String(a.cache ?? './cache')
const pub = publicClient() as any
const registry = registryAddress()
const abi = registryAbi()
const sender = new EcdsaSender() // swap for a frame-tx sender to run the worker from a leanSPHINCS account
mkdirSync(cache, { recursive: true })

// ---- 1. model file: reuse the cache if its hash matches the on-chain hash, otherwise rebuild from blobs
const model = await readModel(pub, registry, modelId)
if (model.status !== 2) throw new Error('model is not Ready')
const modelPath = join(cache, `model-${modelId}-${model.fileSha256.slice(2, 14)}.gguf`)
if (!(existsSync(modelPath) && (await sha256File(modelPath)) === model.fileSha256)) {
  console.log('assembling model from blobs...')
  const refs = await readRefs(pub, registry, modelId, model.blobCount)
  const tmp = modelPath + '.part'
  await assembleModel({ model, refs, source: new BeaconClient(need('BEACON_URL')), outPath: tmp, onProgress: (d, t) => d % 100 === 0 && console.log(`  ${d}/${t}`) })
  renameSync(tmp, modelPath)
}
console.log(`model ready: ${modelPath}`)

// ---- 2. backend
const backend: InferenceBackend = a.echo
  ? new EchoBackend()
  : new LlamaServerBackend({ url: process.env.LLAMA_URL, bin: process.env.LLAMA_SERVER_BIN })
await backend.start(modelPath)

// ---- 3. event loop: backfill, then poll
const statePath = join(cache, `worker-${modelId}.json`)
let cursor = BigInt(a['from-block'] ? String(a['from-block']) : existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')).next : (process.env.REGISTRY_DEPLOY_BLOCK ?? '0'))

async function handle(ev: any) {
  const id: bigint = ev.args.promptId
  const p: any = await pub.readContract({ address: registry, abi, functionName: 'prompts', args: [id] })
  if (Number(p[1]) !== 1) return // not Pending any more (served by someone else, cancelled, or replayed)
  const prompt = new TextDecoder().decode(hexToBytes(ev.args.prompt as Hex))
  const t = Date.now()
  const text = await backend.complete({ prompt, maxTokens: ev.args.maxTokens, temperature: ev.args.temperatureMilli / 1000, seed: ev.args.seed })
  const result = truncateUtf8(text, 32 * 1024) // MAX_RESULT_BYTES
  const hash = await sender.send(registry, encodeFunctionData({ abi, functionName: 'fulfillPrompt', args: [id, bytesToHex(result)] }))
  const rc = await pub.waitForTransactionReceipt({ hash })
  console.log(`prompt ${id}: ${rc.status} (${Date.now() - t} ms, ${result.length} bytes) tx ${hash}`)
}

let stop = false
process.on('SIGINT', () => (stop = true))
while (!stop) {
  try {
    const head: bigint = await pub.getBlockNumber()
    while (cursor <= head && !stop) {
      const to = cursor + 4_999n < head ? cursor + 4_999n : head
      const logs = await pub.getContractEvents({ address: registry, abi, eventName: 'PromptSubmitted', args: { modelId }, fromBlock: cursor, toBlock: to })
      for (const ev of logs) await handle(ev) // FIFO: logs are ordered by block and log index
      cursor = to + 1n
      writeFileSync(statePath, JSON.stringify({ next: cursor.toString() }))
    }
  } catch (e) {
    console.error('loop error:', String(e))
  }
  await new Promise((r) => setTimeout(r, 4000))
}
await backend.stop()
