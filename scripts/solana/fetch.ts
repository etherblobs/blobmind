// Rebuild a model file from Solana using only the manifest written by `npm run sol-upload`. Needs no wallet and no SOL: it only reads.
//   npm run sol-fetch -- solana-manifest-<name>.json --out rebuilt.gguf
// Env: SOL_RPC (defaults to the cluster named in the manifest).
import { createWriteStream, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createSolanaRpc, type Address } from '@solana/kit'

type Manifest = { name: string; bytes: number; sha256: string; cluster: string; dataOffset: number; accounts: { address: Address; offset: number; length: number }[] }

const args = process.argv.slice(2)
const outAt = args.indexOf('--out')
const out = outAt >= 0 ? args[outAt + 1] : 'rebuilt.bin'
const manifestPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--out')
if (!manifestPath) { console.error('usage: npm run sol-fetch -- <manifest.json> --out rebuilt.gguf'); process.exit(1) }

const m = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest
const rpc = createSolanaRpc(process.env.SOL_RPC ?? m.cluster)

async function readAccount(a: Manifest['accounts'][number]): Promise<Buffer> {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await rpc.getAccountInfo(a.address, { encoding: 'base64', dataSlice: { offset: m.dataOffset, length: a.length }, commitment: 'confirmed' }).send()
      if (!r.value) throw new Error(`account ${a.address} not found (the test network may have been reset)`)
      const b = Buffer.from(r.value.data[0], 'base64')
      if (b.length !== a.length) throw new Error(`account ${a.address} holds ${b.length} bytes, expected ${a.length}`)
      return b
    } catch (e) {
      if (attempt >= 4) throw e
      await new Promise((r) => setTimeout(r, 500 * attempt))
    }
  }
}

async function main() {
  console.log(`rebuilding ${m.name} (${m.bytes} bytes) from ${m.accounts.length} accounts on ${process.env.SOL_RPC ?? m.cluster}`)
  const file = createWriteStream(out), hash = createHash('sha256')
  const t0 = Date.now()
  for (let i = 0; i < m.accounts.length; i += 8) {
    const parts = await Promise.all(m.accounts.slice(i, i + 8).map(readAccount)) // read 8 at once, write in order
    for (const p of parts) { hash.update(p); if (!file.write(p)) await once(file, 'drain') }
    process.stdout.write(`\r  ${Math.min(i + 8, m.accounts.length)}/${m.accounts.length} accounts   `)
  }
  file.end(); await once(file, 'finish')
  const got = hash.digest('hex')
  console.log(`\nwrote ${out} in ${((Date.now() - t0) / 1000).toFixed(0)} s`)
  console.log(`sha256   ${got}`)
  console.log(`expected ${m.sha256}`)
  console.log(got === m.sha256 ? 'MATCH: this is exactly the file that was uploaded.' : 'MISMATCH: the file does not match.')
  process.exit(got === m.sha256 ? 0 : 3)
}
main().catch((e) => { console.error(`\nstopped: ${e instanceof Error ? e.message : e}`); process.exit(1) })
