// Anti-pruning keeper. Re-posts blobs whose newest posting is older than --max-age-days
// (default 12; the CL keeps blobs ~18.2 days). Identical bytes => identical versioned hash,
// so the contract accepts this as a "refresh" and only moves the slot.
//
//   RPC_URL BEACON_URL PRIVATE_KEY REGISTRY  npx tsx scripts/keepalive.ts --model-id 1 [--loop] [--max-age-days 12]
import { BeaconClient } from '../src/lib/beacon.js'
import { decodeBlob, encodeBlob } from '../src/lib/codec.js'
import { MAX_BLOBS_PER_TX } from '../src/lib/constants.js'
import { account, args, chainId, need, publicClient, registryAddress } from '../src/lib/env.js'
import { getKzg, prepareBlob } from '../src/lib/kzg.js'
import { BlobPoster } from '../src/lib/poster.js'
import { readModel, readRefs, type BlobRefInfo } from '../src/lib/registry.js'
import { registryAbi } from '../src/lib/registry.js'

const a = args()
const modelId = BigInt(String(a['model-id'] ?? '1'))
const maxAgeSlots = Math.floor((Number(a['max-age-days'] ?? 12) * 86400) / 12)
const pub = publicClient() as any
const registry = registryAddress()
const beacon = new BeaconClient(need('BEACON_URL'))
const poster = new BlobPoster({ pub, account: account(), registry, chainId: chainId() })
await getKzg()

async function currentSlot(): Promise<number> {
  const [g, sps] = [await beacon.genesisTime(), await beacon.secondsPerSlot()]
  const b = await pub.getBlock()
  return Math.floor((Number(b.timestamp) - g) / sps)
}

async function once() {
  const model = await readModel(pub, registry, modelId)
  const refs = await readRefs(pub, registry, modelId, model.blobsRegistered)
  const now = await currentSlot()
  const stale = refs.filter((r) => now - r.slot >= maxAgeSlots)
  console.log(`slot ${now}: ${stale.length}/${refs.length} blobs older than ${maxAgeSlots} slots`)
  if (!stale.length) return

  // contiguous runs of <= 6 indices (postBlobs maps blob i of the tx to startIndex + i)
  const runs: BlobRefInfo[][] = []
  for (const r of stale) {
    const last = runs[runs.length - 1]
    if (last && last[last.length - 1].index + 1 === r.index && last.length < MAX_BLOBS_PER_TX) last.push(r)
    else runs.push([r])
  }
  let nonce = await poster.pendingNonce()
  for (const run of runs) {
    const bySlot = await beacon.getBlobs(run[0].slot, run.map((r) => r.versionedHash)) // may span slots in theory; runs of one upload tx share a slot
    const prepared = []
    for (const r of run) {
      let blob = bySlot.get(r.versionedHash)
      if (!blob) blob = (await beacon.getBlobs(r.slot, [r.versionedHash])).get(r.versionedHash)
      if (!blob) throw new Error(`blob ${r.index} (slot ${r.slot}) already pruned from this beacon node: restore it from an archive source`)
      prepared.push(await prepareBlob(encodeBlob(decodeBlob(blob)))) // re-encode == same bytes
    }
    const h = await poster.send(modelId, run[0].index, prepared, nonce++)
    const p = await poster.confirm(h)
    console.log(`refreshed ${run[0].index}..${run[run.length - 1].index} at slot ${p.slot}`)
  }
}
void registryAbi

do {
  try { await once() } catch (e) { console.error(String(e)); if (!a.loop) process.exit(1) }
  if (a.loop) await new Promise((r) => setTimeout(r, 6 * 3600_000))
} while (a.loop)
