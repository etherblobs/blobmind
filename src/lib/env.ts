import { createPublicClient, defineChain, http, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { HEGOTA_DEVNET_0 } from './constants.js'

// Load ./.env (or the file named by ENV_FILE) when present (Node 20.12+). Variables already set in the shell win.
try {
  process.loadEnvFile(process.env.ENV_FILE ?? '.env')
} catch {
  /* no .env file: rely on the shell environment */
}

// Public read-only defaults for hegota-devnet-0 and the first Blobmind registry, so reading a model needs no setup.
// A value in .env or the shell always wins. PRIVATE_KEY has no default.
const DEFAULTS: Record<string, string> = {
  RPC_URL: 'https://rpc.hegota-devnet-0.ethpandaops.io',
  BEACON_URL: 'https://beacon.hegota-devnet-0.ethpandaops.io',
  CHAIN_ID: '705632405',
  REGISTRY: '0xd34a521163e68e3d55347046c21588775c7d47ea',
  REGISTRY_DEPLOY_BLOCK: '32689',
}
for (const [k, v] of Object.entries(DEFAULTS)) if (!process.env[k]) process.env[k] = v

/** The model the website shows first (Qwen3.5-0.8B in the first registry). */
export const FEATURED_MODEL_ID = '2'

export function need(name: string): string {
  const v = process.env[name]
  if (!v) {
    if (name === 'PRIVATE_KEY') throw new Error('No wallet found. Run: npm run new-wallet   (then get free test ETH, see the Contribute page)')
    throw new Error(`missing env ${name}`)
  }
  return v
}

export const chainId = () => Number(process.env.CHAIN_ID ?? HEGOTA_DEVNET_0.chainId)

export const chain = () =>
  defineChain({
    id: chainId(),
    name: 'hegota-devnet-0',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [need('RPC_URL')] } },
  })

export const publicClient = () => createPublicClient({ chain: chain(), transport: http(need('RPC_URL'), { timeout: 120_000, retryCount: 5, retryDelay: 1500 }) })
export const account = () => privateKeyToAccount(need('PRIVATE_KEY') as Hex)
export const registryAddress = () => need('REGISTRY') as Address

/** Minimal --flag value parser. */
export function args(argv = process.argv.slice(2)): Record<string, string | true> {
  const out: Record<string, string | true> = {}
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue
    const k = argv[i].slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) out[k] = true
    else {
      out[k] = next
      i++
    }
  }
  return out
}
