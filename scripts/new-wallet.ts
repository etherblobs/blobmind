// Create a throwaway devnet wallet and store its private key in .env (the key is never printed).
//   npm run new-wallet            writes PRIVATE_KEY into .env (created from .env.example if missing)
// Refuses to overwrite a PRIVATE_KEY that is already set.
import { existsSync, readFileSync, writeFileSync, copyFileSync, chmodSync } from 'node:fs'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

const file = process.env.ENV_FILE ?? '.env'
if (!existsSync(file)) {
  if (!existsSync('.env.example')) throw new Error('run this inside the blobmind folder (.env.example not found)')
  copyFileSync('.env.example', file)
}
let text = readFileSync(file, 'utf8')
const m = text.match(/^PRIVATE_KEY=(.*)$/m)
const current = (m?.[1] ?? '').split('#')[0].trim()
if (current && current !== '0x...') {
  console.error(`${file} already has a PRIVATE_KEY, so nothing was changed. Your address:`)
  console.error(privateKeyToAccount(current as `0x${string}`).address)
  process.exit(1)
}
const key = generatePrivateKey()
const addr = privateKeyToAccount(key).address
text = m ? text.replace(/^PRIVATE_KEY=.*$/m, `PRIVATE_KEY=${key}`) : `${text.replace(/\n?$/, '\n')}PRIVATE_KEY=${key}\n`
writeFileSync(file, text)
try { chmodSync(file, 0o600) } catch { /* not supported on this platform */ }
console.log(`Created a new wallet and saved its key in ${file} (never share that file).`)
console.log(`Your address: ${addr}`)
console.log('Next: request free test ETH for this address at https://faucet.hegota-devnet-0.ethpandaops.io')
