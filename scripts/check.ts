// "Am I ready?" check. Prints ok or FAIL with the fix for each requirement.
//   npm run check               reading models (needs only Node and a network connection)
//   npm run check -- --wallet   also checks that you have a wallet with test ETH (keeper, upload, audit, worker)
import { formatEther } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { BeaconClient } from '../src/lib/beacon.js'
import { args, chainId, need, publicClient } from '../src/lib/env.js'

const a = args()
let failed = false
const ok = (m: string) => console.log(`  ok    ${m}`)
const bad = (m: string, fix: string) => {
  failed = true
  console.log(`  FAIL  ${m}\n        fix: ${fix}`)
}

const [maj, min] = process.versions.node.split('.').map(Number)
maj > 20 || (maj === 20 && min >= 12) ? ok(`Node.js ${process.versions.node}`) : bad(`Node.js ${process.versions.node} is too old`, 'install the LTS version from nodejs.org, then open a new Terminal window')

try {
  const pub = publicClient()
  const id = await pub.getChainId()
  id === chainId() ? ok(`network reachable (chain ${id})`) : bad(`wrong network (chain ${id})`, 'remove RPC_URL from your .env file')
  try {
    const g = await new BeaconClient(need('BEACON_URL')).genesisTime()
    ok(`blob server reachable (genesis ${g})`)
  } catch (e) {
    bad(`blob server not reachable: ${(e as Error).message.slice(0, 80)}`, 'check your internet connection and run this again in a minute')
  }
  if (a.wallet) {
    const key = process.env.PRIVATE_KEY
    if (!key || key === '0x...') bad('no wallet yet', 'run: npm run new-wallet')
    else {
      const addr = privateKeyToAccount(key as `0x${string}`).address
      ok(`wallet ${addr}`)
      const bal = await pub.getBalance({ address: addr })
      bal > 0n ? ok(`balance ${formatEther(bal)} test ETH`) : bad('balance is 0', `request test ETH for ${addr} at https://faucet.hegota-devnet-0.ethpandaops.io and wait a minute`)
    }
  }
} catch (e) {
  bad(`network not reachable: ${(e as Error).message.split('\n')[0].slice(0, 100)}`, 'check your internet connection and run this again')
}
console.log(failed ? '\nNot ready yet: fix the lines marked FAIL, then run this again.' : '\nAll good: you are ready.')
process.exit(failed ? 1 : 0)
