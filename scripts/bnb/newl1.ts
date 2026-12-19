// Experiment: can BNB New L1 devnet hold model data as plain calldata (no blobs)?
//   npm run newl1 -- wallet            create a throwaway wallet, key saved in .env.newl1 (never printed)
//   npm run newl1 -- balance           chain id, block number, your balance, gas price
//   npm run newl1 -- bridge [bnb]      move test BNB from BSC Testnet to the same address on New L1 devnet (default 0.1)
//   npm run newl1 -- test [kb,kb,...]  send calldata of each size to yourself, read it back, compare sha256
// Devnet only. Use a dedicated wallet funded with test BNB bridged from BSC Testnet.
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createPublicClient, createWalletClient, defineChain, formatEther, http, parseAbi, parseEther, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

const ENV = process.env.ENV_FILE ?? '.env.newl1'
const RPC = process.env.NEWL1_RPC ?? 'https://newl1-devnet-rpc.bnbchain.org/'
const EXPECTED_CHAIN_ID = 1105

const chain = defineChain({
  id: EXPECTED_CHAIN_ID,
  name: 'BNB New L1 devnet',
  nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
})
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 60_000 }) })

function readKey(): `0x${string}` | undefined {
  if (!existsSync(ENV)) return undefined
  const m = readFileSync(ENV, 'utf8').match(/^PRIVATE_KEY=(0x[0-9a-fA-F]{64})\s*$/m)
  return m?.[1] as `0x${string}` | undefined
}
function needKey(): `0x${string}` {
  const k = readKey()
  if (!k) { console.error(`No wallet yet. Run: npm run newl1 -- wallet`); process.exit(1) }
  return k
}
const sha = (b: Uint8Array | Buffer) => createHash('sha256').update(b).digest('hex')
const short = (e: unknown) => String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? e).split('\n')[0].slice(0, 300)

// Deterministic pseudo-random bytes (xorshift32), so every run is reproducible and not trivially compressible.
function payload(bytes: number, seed: number): Buffer {
  const out = Buffer.alloc(bytes)
  let s = (seed * 2654435761) >>> 0 || 1
  for (let i = 0; i < bytes; i++) { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; out[i] = s & 0xff }
  return out
}

async function wallet() {
  if (readKey()) { console.log(`${ENV} already has a wallet, nothing changed.\nYour address: ${privateKeyToAccount(needKey()).address}`); return }
  const key = generatePrivateKey()
  const prev = existsSync(ENV) ? readFileSync(ENV, 'utf8').replace(/\n?$/, '\n') : ''
  writeFileSync(ENV, `${prev}PRIVATE_KEY=${key}\n`)
  try { chmodSync(ENV, 0o600) } catch { /* not supported here */ }
  console.log(`Created a devnet wallet. Its key is saved in ${ENV} (never share that file).`)
  console.log(`Your address: ${privateKeyToAccount(key).address}`)
  console.log('Next: bridge a little test BNB (tBNB) from BSC Testnet to this address on New L1 devnet.')
}

async function balance() {
  const addr = privateKeyToAccount(needKey()).address
  const [id, block, bal, gasPrice] = await Promise.all([pub.getChainId(), pub.getBlockNumber(), pub.getBalance({ address: addr }), pub.getGasPrice()])
  console.log(`rpc       ${RPC}`)
  console.log(`chainId   ${id}${id === EXPECTED_CHAIN_ID ? '' : `   <-- expected ${EXPECTED_CHAIN_ID}, devnet may have been reset or renumbered`}`)
  console.log(`block     ${block}`)
  console.log(`address   ${addr}`)
  console.log(`balance   ${formatEther(bal)} BNB`)
  console.log(`gasPrice  ${gasPrice} wei`)
}

// ---- bridge: BSC Testnet -> New L1 devnet (addresses from docs.bnbchain.org/newl1/developers/cross-chain-bridge, checked below) ----
const bscTestnet = defineChain({
  id: 97,
  name: 'BSC Testnet',
  nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
  rpcUrls: { default: { http: ['https://bsc-testnet-dataseed.bnbchain.org'] } },
})
const TOKEN_HUB_BSC = '0x89846F3935edAAF1D9343d8C28F32Ff7A4F28215' as const
const CROSS_CHAIN_HUB = '0x0000000000000000000000000000000000002000' as const
const TRANSFER_LOCKED = '0x177324ae85361dbd3f63aab4130d0954c6bff770d4664ac9ea69a0d839802678'
const hubAbi = parseAbi([
  'function minDeliveryFee() view returns (uint128)',
  'function transferOut(address recipient, uint128 deliveryFee) payable',
])
const hubRecordAbi = parseAbi([
  'function terminalRecord(bytes32) view returns (bool, (bool, bool, address, uint128, address, bool))',
])

async function bridge(amount: string) {
  const account = privateKeyToAccount(needKey())
  const bsc = createPublicClient({ chain: bscTestnet, transport: http(undefined, { timeout: 60_000 }) })
  const wbsc = createWalletClient({ account, chain: bscTestnet, transport: http(undefined, { timeout: 60_000 }) })
  const code = await bsc.getCode({ address: TOKEN_HUB_BSC })
  if (!code || code === '0x') { console.error('No contract at the TokenHub address on BSC Testnet. The bridge address probably changed: check docs.bnbchain.org/newl1/developers/cross-chain-bridge'); process.exit(1) }
  const fee = await bsc.readContract({ address: TOKEN_HUB_BSC, abi: hubAbi, functionName: 'minDeliveryFee' })
  const value = parseEther(amount)
  const bal = await bsc.getBalance({ address: account.address })
  console.log(`BSC Testnet balance ${formatEther(bal)} tBNB, bridging ${amount} + fee ${formatEther(fee)}`)
  if (bal < value + fee + parseEther('0.005')) { console.error('Not enough tBNB for the amount, the fee and gas. Get tBNB from the BSC Testnet faucet first.'); process.exit(1) }
  const before = await pub.getBalance({ address: account.address })
  const hash = await wbsc.writeContract({ address: TOKEN_HUB_BSC, abi: hubAbi, functionName: 'transferOut', args: [account.address, fee], value: value + fee })
  console.log(`sent on BSC Testnet: ${hash}`)
  const rc = await bsc.waitForTransactionReceipt({ hash, timeout: 90_000 })
  const log = rc.logs.find((l) => l.topics[0] === TRANSFER_LOCKED)
  const messageId = log?.topics[1]
  console.log(`status ${rc.status}, messageId ${messageId ?? '(TransferLocked event not found)'}`)
  if (rc.status !== 'success' || !messageId) process.exit(1)
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 3000))
    const [done, rec] = await pub.readContract({ address: CROSS_CHAIN_HUB, abi: hubRecordAbi, functionName: 'terminalRecord', args: [messageId] }).catch(() => [false, undefined] as const)
    const now = await pub.getBalance({ address: account.address })
    if (done || now > before) {
      console.log(`New L1 devnet: outcome recorded=${done}${rec ? ` success=${rec[0]}` : ''}, balance ${formatEther(now)} BNB`)
      console.log(now > before ? 'Delivered.' : 'Recorded but balance unchanged: it may be a locked credit. Tell me this output.')
      return
    }
  }
  console.log('Not delivered after 2 minutes. Check later with: npm run newl1 -- balance')
}

async function test(sizesKb: number[]) {
  const account = privateKeyToAccount(needKey())
  const wc = createWalletClient({ account, chain, transport: http(RPC, { timeout: 60_000 }) })
  const id = await pub.getChainId()
  if (id !== EXPECTED_CHAIN_ID) console.log(`warning: chain id is ${id}, not ${EXPECTED_CHAIN_ID}`)
  console.log(`from ${account.address}, balance ${formatEther(await pub.getBalance({ address: account.address }))} BNB\n`)
  const rows: string[] = []
  for (const kb of sizesKb) {
    const bytes = Math.round(kb * 1024)
    const data = payload(bytes, bytes)
    const want = sha(data)
    process.stdout.write(`[${kb} KB] `)
    try {
      const gasPrice = await pub.getGasPrice()
      const est = await pub.estimateGas({ account, to: account.address, data: toHex(data) })
      const gas = (est * 105n) / 100n // the docs say fees are charged on the declared gas limit, so keep the margin small
      const t0 = Date.now()
      const hash = await wc.sendTransaction({ to: account.address, data: toHex(data), gas, gasPrice, type: 'legacy' })
      const rc = await pub.waitForTransactionReceipt({ hash, timeout: 90_000 })
      const ms = Date.now() - t0
      const tx = await pub.getTransaction({ hash })
      const back = Buffer.from(tx.input.slice(2), 'hex')
      const ok = back.length === bytes && sha(back) === want
      const cost = gas * gasPrice
      console.log(`${ok ? 'MATCH' : 'MISMATCH'}  status=${rc.status} estimate=${est} gas/byte=${(Number(est) / bytes).toFixed(1)} fee=${formatEther(cost)} BNB ${ms} ms block=${rc.blockNumber}`)
      console.log(`        tx ${hash}`)
      rows.push(`${kb} KB: ${ok ? 'ok' : 'MISMATCH'}, estimate ${est} gas (${(Number(est) / bytes).toFixed(1)} gas/byte), fee ${formatEther(cost)} BNB`)
      if (!ok) break
    } catch (e) {
      console.log(`FAILED  ${short(e)}`)
      rows.push(`${kb} KB: FAILED (${short(e)})`)
      break // the first failure marks the limit; larger sizes would fail the same way
    }
  }
  console.log('\nSummary\n' + rows.map((r) => '  ' + r).join('\n'))
}

const [cmd, arg] = process.argv.slice(2)
if (cmd === 'wallet') await wallet()
else if (cmd === 'balance') await balance()
else if (cmd === 'bridge') await bridge(arg ?? '0.1')
else if (cmd === 'test') await test((arg ?? '10,100,380').split(',').map(Number).filter((n) => n > 0))
else { console.log('usage: npm run newl1 -- wallet | balance | bridge [bnb] | test [kb,kb,...]'); process.exit(1) }
