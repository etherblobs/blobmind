// Deploy BlobModelRegistry. Genesis time and slot length are read from the beacon node, not hard-coded.
// env: RPC_URL BEACON_URL PRIVATE_KEY [CHAIN_ID]
import { createWalletClient, http } from 'viem'
import { BeaconClient } from '../src/lib/beacon.js'
import { account, chain, need, publicClient } from '../src/lib/env.js'
import { registryArtifact } from '../src/lib/registry.js'

const beacon = new BeaconClient(need('BEACON_URL'))
const [genesis, sps] = [await beacon.genesisTime(), await beacon.secondsPerSlot()]
console.log(`genesis_time=${genesis} secondsPerSlot=${sps}`)

const wallet = createWalletClient({ account: account(), chain: chain(), transport: http(need('RPC_URL'), { timeout: 120_000, retryCount: 5, retryDelay: 1500 }) })
const art = registryArtifact()
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [BigInt(genesis), sps] })
const rc = await publicClient().waitForTransactionReceipt({ hash })
console.log(`REGISTRY=${rc.contractAddress}`)
console.log(`REGISTRY_DEPLOY_BLOCK=${rc.blockNumber}`)
