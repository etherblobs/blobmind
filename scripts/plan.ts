// Capacity / cost planner.  npx tsx scripts/plan.ts [--base-fee-gwei 1] [--tip-gwei 1] [bytes...]
import { blobCountFor } from '../src/lib/codec.js'
import { args } from '../src/lib/env.js'
import { DEVNET_TARGET_BLOBS_PER_BLOCK, MAX_BLOBS_PER_TX, PAYLOAD_PER_BLOB, RETENTION_SLOTS } from '../src/lib/constants.js'

const a = args()
const baseFeeGwei = Number(a['base-fee-gwei'] ?? 1)
const tipGwei = Number(a['tip-gwei'] ?? 1)
const GAS_PER_BLOB = 131072n
const FRACTION = 11_684_671n // bpo2 blobSchedule.baseFeeUpdateFraction in hegota-devnet-0 genesis.json
const fakeExp = (factor: bigint, num: bigint, den: bigint) => {
  let i = 1n, out = 0n, acc = factor * den
  while (acc > 0n) { out += acc; acc = (acc * num) / (den * i); i++ }
  return out / den
}
// measured in test/registry.test.ts: ~55k execution gas per appended blob (2 SSTORE + log) + ~24k per tx
const execGas = (blobsInTx: number) => 24_000 + 55_000 * blobsInTx

const rest = process.argv.slice(2).filter((x) => !x.startsWith('--') && !isNaN(Number(x)) && Number(x) > 1000)
const sizes = rest.length ? rest.map(Number) : [300e6, 500e6, 1e9, 2 ** 30]
console.log(`payload/blob ${PAYLOAD_PER_BLOB} B | blobs/tx ${MAX_BLOBS_PER_TX} | blob target ${DEVNET_TARGET_BLOBS_PER_BLOCK} | retention ${RETENTION_SLOTS} slots = ${(RETENTION_SLOTS * 12 / 86400).toFixed(2)} days`)
console.log(`assumptions: base fee ${baseFeeGwei} gwei, tip ${tipGwei} gwei, nobody else posts blobs, EIP-4844 fee curve with EIP-7918 floor approximated as baseFee/16 wei`)

for (const bytes of sizes) {
  const n = blobCountFor(bytes)
  const txs = Math.ceil(n / MAX_BLOBS_PER_TX)
  const execWei = (txs * execGas(MAX_BLOBS_PER_TX)) * (baseFeeGwei + tipGwei) * 1e9
  console.log(`\n${(bytes / 1e6).toFixed(0)} MB: ${n} blobs in ${txs} txs; execution cost ~${(execWei / 1e18).toFixed(4)} ETH`)
  for (const perBlock of [6, 12, 18, 21]) {
    const blocks = Math.ceil(n / perBlock)
    let excess = 0n, cost = 0n, last = 1n
    const floor = BigInt(Math.floor((baseFeeGwei * 1e9) / 16))
    let left = n
    for (let b = 0; b < blocks; b++) {
      const used = Math.min(perBlock, left); left -= used
      let fee = fakeExp(1n, excess, FRACTION)
      if (fee < floor) fee = floor
      last = fee
      cost += BigInt(used) * GAS_PER_BLOB * fee
      const gasUsed = BigInt(used) * GAS_PER_BLOB
      const target = BigInt(DEVNET_TARGET_BLOBS_PER_BLOCK) * GAS_PER_BLOB
      excess = excess + gasUsed > target ? excess + gasUsed - target : 0n
    }
    console.log(`  ${String(perBlock).padStart(2)} blobs/block -> ${String(blocks).padStart(5)} blocks, ${String(Math.round(blocks * 12 / 60)).padStart(4)} min, last blob fee ${last} wei, blob cost ${(Number(cost) / 1e18).toPrecision(2)} ETH`)
  }
}
