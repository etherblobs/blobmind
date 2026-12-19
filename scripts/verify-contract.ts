// Check that the code deployed at an address was built from contracts/BlobModelRegistry.sol.
//   npm run verify-contract -- [0xAddress]      (default: REGISTRY from .env)
// It compiles the source with the same settings as `npm run compile`, then compares the result with the
// bytecode on chain. The two immutables (GENESIS_TIME, SECONDS_PER_SLOT) are masked and printed separately.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import solc from 'solc'
import { createPublicClient, http, type Address } from 'viem'

try { process.loadEnvFile(process.env.ENV_FILE ?? '.env') } catch { /* no .env: rely on the shell */ }
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((f) => {
    const p = join(d, f)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.sol') ? [p] : []
  })
const sources: Record<string, { content: string }> = {}
for (const f of walk(join(root, 'contracts'))) sources[f.slice(root.length + 1)] = { content: readFileSync(f, 'utf8') }

// Same settings as scripts/compile.ts: do not change one without the other.
const out = JSON.parse(
  solc.compile(
    JSON.stringify({
      language: 'Solidity',
      sources,
      settings: {
        evmVersion: 'prague',
        optimizer: { enabled: true, runs: 200 },
        outputSelection: { '*': { '*': ['evm.deployedBytecode.object', 'evm.deployedBytecode.immutableReferences'] } },
      },
    }),
  ),
)
const built = out.contracts?.['contracts/BlobModelRegistry.sol']?.BlobModelRegistry?.evm?.deployedBytecode
if (!built) {
  console.error('compile failed', out.errors)
  process.exit(1)
}

const rpc = process.env.RPC_URL
const address = (process.argv[2] ?? process.env.REGISTRY) as Address | undefined
if (!rpc || !address) {
  console.error('set RPC_URL and REGISTRY (source .env first), or pass the address as an argument')
  process.exit(1)
}
const client = createPublicClient({ transport: http(rpc, { timeout: 120_000, retryCount: 5, retryDelay: 1500 }) })
const onchain = ((await client.getCode({ address })) ?? '0x').slice(2).toLowerCase()
const local = (built.object as string).toLowerCase()

// Mask each immutable (32-byte slots) in both, then drop the trailing CBOR metadata (its length is the last 2 bytes).
const mask = (hex: string) => {
  let b = hex
  for (const refs of Object.values<any[]>(built.immutableReferences ?? {}))
    for (const { start, length } of refs) b = b.slice(0, start * 2) + '0'.repeat(length * 2) + b.slice((start + length) * 2)
  const metaLen = parseInt(b.slice(-4), 16) + 2
  return b.slice(0, b.length - metaLen * 2)
}
console.log(`address       ${address}`)
console.log(`on-chain size ${onchain.length / 2} bytes, built size ${local.length / 2} bytes`)
const same = onchain.length === local.length && mask(onchain) === mask(local)
console.log(same ? 'RESULT        MATCH: deployed code equals the compiled source (immutables and metadata ignored)' : 'RESULT        MISMATCH')
for (const refs of Object.values<any[]>(built.immutableReferences ?? {})) {
  const { start, length } = refs[0]
  console.log(`immutable at byte ${start}: 0x${BigInt('0x' + onchain.slice(start * 2, (start + length) * 2)).toString(16)}`)
}
process.exit(same ? 0 : 2)
