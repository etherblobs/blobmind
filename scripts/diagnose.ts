// Explain a failed transaction: gas limit vs gas used, and the revert reason when the node can trace it.
//   npm run diagnose -- 0x<txhash>
import { decodeErrorResult } from 'viem'
import { publicClient } from '../src/lib/env.js'
import { registryAbi } from '../src/lib/registry.js'

const hash = process.argv.slice(2).find((x) => x.startsWith('0x')) as `0x${string}` | undefined
if (!hash) throw new Error('usage: npm run diagnose -- 0x<txhash>')
const p = publicClient()
const [r, t] = await Promise.all([p.getTransactionReceipt({ hash }), p.getTransaction({ hash })])
console.log({ status: r.status, block: r.blockNumber, txIndex: r.transactionIndex, gasLimit: t.gas, gasUsed: r.gasUsed, to: r.to })
if (r.gasUsed >= (t.gas * 98n) / 100n) console.log('=> gasUsed is at the limit: most likely out of gas. Raise GAS_PER_BLOB.')
try {
  const tr: any = await p.request({ method: 'debug_traceTransaction', params: [hash, { tracer: 'callTracer' }] } as any)
  console.log('trace error:', tr.error, 'output:', tr.output)
  if (tr.output && tr.output !== '0x') {
    try {
      console.log('decoded:', decodeErrorResult({ abi: registryAbi(), data: tr.output }))
    } catch {
      console.log('output is not a registry custom error')
    }
  }
} catch (e: any) {
  console.log('debug_traceTransaction not available on this node:', String(e.shortMessage ?? e.message).slice(0, 120))
}
