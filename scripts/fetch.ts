// Rebuild the .gguf from blobs using only the registry (EL) and the Beacon API (CL).
//   npm run fetch                          rebuild the featured model (needs no setup)
//   npm run fetch -- --model-id 2 --out model.gguf
//   RPC_URL, BEACON_URL, REGISTRY can be overridden in .env
import { BeaconClient } from '../src/lib/beacon.js'
import { assembleModel, BlobsMissingError } from '../src/lib/assemble.js'
import { args, FEATURED_MODEL_ID, need, publicClient, registryAddress } from '../src/lib/env.js'
import { readModel, readRefs } from '../src/lib/registry.js'
import { evaluateTrust, readAttestations } from '../src/lib/attest.js'
import type { Address } from 'viem'

const a = args()
const modelId = BigInt(String(a['model-id'] ?? FEATURED_MODEL_ID))
const pub = publicClient() as any
const model = await readModel(pub, registryAddress(), modelId)
const out = String(a.out ?? `${model.name.replace(/[^A-Za-z0-9._-]+/g, '-')}.gguf`)
const refs = await readRefs(pub, registryAddress(), modelId, model.blobsRegistered)
console.log(`${model.name}: ${model.totalBytes} bytes, ${model.blobCount} blobs, status=${model.status === 2 ? 'Ready' : 'Uploading'}`)
// Optional trust gate: --trust 0xAuditor1,0xAuditor2 [--min-endorse 1] (or TRUSTED_ATTESTERS in env).
// Without it the file is verified only against the on-chain hash, which proves identity, not safety.
const trustList = String(a.trust ?? process.env.TRUSTED_ATTESTERS ?? '').split(',').map((x) => x.trim()).filter(Boolean) as Address[]
if (trustList.length) {
  const t = evaluateTrust(await readAttestations(pub, registryAddress(), modelId), trustList, model.manifestRoot, Number(a['min-endorse'] ?? 1))
  console.log(`attestations: endorsed by ${t.endorsedBy.length}, flagged by ${t.flaggedBy.length}, no statement from ${t.missing.length} of ${trustList.length} trusted`)
  if (!t.ok && !a.force) {
    console.error(`refusing to build: ${t.reasons.join('; ')} (use --force to override)`)
    process.exit(3)
  }
} else {
  console.log('note: no --trust list given; the file will be checked against its hash only, not against any audit')
}
try {
  await assembleModel({
    model, refs, outPath: out,
    source: new BeaconClient(need('BEACON_URL')),
    concurrency: Number(a.concurrency ?? 6),
    onProgress: (d, t) => d % 50 === 0 && console.log(`  ${d}/${t}`),
  })
  console.log(`\nDONE: ${out}`)
  console.log(`VERIFIED: its sha256 matches the one stored on-chain (${model.fileSha256})`)
  console.log(`Run it:   llama-cli -m ${out} -p "Say hello in one sentence." -n 40`)
} catch (e) {
  if (e instanceof BlobsMissingError) {
    console.error(e.message)
    process.exit(2)
  }
  throw e
}
