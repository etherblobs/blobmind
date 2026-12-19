// Publish, list or revoke attestations for a model's weights.
//   npx tsx scripts/attest.ts --model-id 1 --list
//   npx tsx scripts/attest.ts --model-id 1 --verdict endorse --report-file eval.md
//   npx tsx scripts/attest.ts --model-id 1 --verdict flag --text "backdoor trigger found: ..."
//   npx tsx scripts/attest.ts --model-id 1 --revoke
import { readFileSync } from 'node:fs'
import { encodeFunctionData, toHex } from 'viem'
import { readAttestations, verdictCode } from '../src/lib/attest.js'
import { args, publicClient, registryAddress } from '../src/lib/env.js'
import { readModel, registryAbi } from '../src/lib/registry.js'
import { EcdsaSender } from '../src/lib/sender.js'

const a = args()
const modelId = BigInt(String(a['model-id'] ?? '1'))
const pub = publicClient() as any
const reg = registryAddress()
const abi = registryAbi()

if (a.list) {
  const m = await readModel(pub, reg, modelId)
  console.log(`${m.name} manifestRoot=${m.manifestRoot}`)
  for (const t of await readAttestations(pub, reg, modelId)) {
    const stale = t.verdict !== 'none' && t.manifestRoot !== m.manifestRoot ? ' (different weights)' : ''
    console.log(`${t.attester}  ${t.verdict.padEnd(7)} rev ${t.revision}  report ${t.reportHash}${stale}`)
  }
  process.exit(0)
}

const sender = new EcdsaSender()
let data
if (a.revoke) {
  data = encodeFunctionData({ abi, functionName: 'revokeAttestation', args: [modelId] })
} else {
  const verdict = verdictCode(String(a.verdict ?? ''))
  const text = a['report-file'] ? readFileSync(String(a['report-file']), 'utf8') : typeof a.text === 'string' ? a.text : ''
  if (!text) throw new Error('give --report-file or --text: an attestation without a report is not accepted')
  const report = toHex(new TextEncoder().encode(text))
  if ((report.length - 2) / 2 > 4096) throw new Error('report is over 4096 bytes: put a summary and findings here, not the whole eval log')
  data = encodeFunctionData({ abi, functionName: 'attest', args: [modelId, verdict, report] })
}
const hash = await sender.send(reg, data)
const rc = await pub.waitForTransactionReceipt({ hash })
console.log(`${rc.status} ${hash}`)
