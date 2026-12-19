// Smoke test of the assumptions this prototype makes about a node pair. Run before uploading.
//   RPC_URL=... BEACON_URL=... npx tsx scripts/probe.ts
import { BeaconClient } from '../src/lib/beacon.js'
import { need, publicClient } from '../src/lib/env.js'

const ok = (m: string) => console.log(`  ok    ${m}`)
const bad = (m: string) => console.log(`  FAIL  ${m}`)
const pub = publicClient() as any
const bc = new BeaconClient(need('BEACON_URL'))

const id = await pub.getChainId()
id === 705632405 ? ok(`chainId ${id} (hegota-devnet-0)`) : bad(`chainId ${id}, expected 705632405`)
const [g, sps] = [await bc.genesisTime(), await bc.secondsPerSlot()]
ok(`beacon genesis_time=${g} slotSeconds=${sps}`)
const blk = await pub.getBlock()
ok(`EL head #${blk.number} ts=${blk.timestamp} -> slot ${Math.floor((Number(blk.timestamp) - g) / sps)} (timestamp-derived)`)
try { ok(`blob base fee ${await pub.getBlobBaseFee()} wei`) } catch { bad('eth_blobBaseFee not available') }

const base = need('BEACON_URL').replace(/\/+$/, '')
for (const path of ['/eth/v1/beacon/blobs/head', '/eth/v1/beacon/blob_sidecars/head']) {
  const r = await fetch(base + path, { headers: { accept: 'application/json' } }).catch((e) => ({ status: -1, e }))
  const s = (r as any).status
  s === 200 ? ok(`${path} -> 200`) : s === 503 ? bad(`${path} -> 503 (not a supernode: cannot rebuild blobs from columns)`) : console.log(`  info  ${path} -> ${s}`)
}
