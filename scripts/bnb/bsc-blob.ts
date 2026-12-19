// Experiment: does BSC Testnet (Chapel) accept a blob transaction, and can the blob be read back over public RPC?
//   npm run bsc-blob -- check    chain id, balance, blob base fee, and which sidecar RPC methods each endpoint answers
//   npm run bsc-blob -- send     send ONE blob to yourself, read it back from the node, verify the versioned hash and payload
// Uses the same throwaway wallet as `npm run newl1` (key in .env.newl1). Needs a little tBNB on BSC Testnet.
import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { bytesToHex, createPublicClient, createWalletClient, defineChain, formatEther, hexToBytes, http, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { encodeBlob, decodeBlob } from '../../src/lib/codec.js'
import { PAYLOAD_PER_BLOB } from '../../src/lib/constants.js'
import { getKzg, prepareBlob, versionedHashOfBlob } from '../../src/lib/kzg.js'
import { buildBlobTx } from '../../src/lib/blobtx.js'

const ENV = process.env.ENV_FILE ?? '.env.newl1'
const ENDPOINTS = (process.env.BSC_RPCS ?? 'https://bsc-testnet-dataseed.bnbchain.org,https://bsc-testnet-rpc.publicnode.com').split(',')
const RPC = ENDPOINTS[0]
const chain = defineChain({ id: 97, name: 'BSC Testnet', nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } })
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 60_000 }) })

const key = (): `0x${string}` => {
  const m = existsSync(ENV) ? readFileSync(ENV, 'utf8').match(/^PRIVATE_KEY=(0x[0-9a-fA-F]{64})\s*$/m) : null
  if (!m) { console.error('No wallet. Run: npm run newl1 -- wallet'); process.exit(1) }
  return m[1] as `0x${string}`
}
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const short = (e: unknown) => String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? e).split('\n')[0].slice(0, 300)
const BLOB_HEX_LEN = 2 + 131_072 * 2

async function rpc(url: string, method: string, params: unknown[]): Promise<{ result?: unknown; error?: { code: number; message: string } }> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30_000) })
  return r.json() as Promise<{ result?: unknown; error?: { code: number; message: string } }>
}
/** The sidecar JSON shape differs between clients, so look for blob-sized hex strings anywhere in the answer. */
function findBlobs(x: unknown, out: Hex[] = []): Hex[] {
  if (typeof x === 'string') { if (x.startsWith('0x') && x.length === BLOB_HEX_LEN) out.push(x as Hex) }
  else if (Array.isArray(x)) x.forEach((v) => findBlobs(v, out))
  else if (x && typeof x === 'object') Object.values(x).forEach((v) => findBlobs(v, out))
  return out
}

async function check() {
  console.log(`chain id ${await pub.getChainId()} (expected 97)`)
  const addr = privateKeyToAccount(key()).address
  console.log(`address ${addr}, balance ${formatEther(await pub.getBalance({ address: addr }))} tBNB`)
  try { console.log(`blob base fee ${await pub.getBlobBaseFee()} wei`) } catch (e) { console.log(`eth_blobBaseFee: ${short(e)}`) }
  const latest = await pub.getBlockNumber()
  for (const url of ENDPOINTS) {
    console.log(`\n${url}`)
    for (const [method, params] of [['eth_getBlobSidecars', ['0x' + latest.toString(16)]], ['eth_getBlobSidecarByTxHash', ['0x' + '00'.repeat(32), true]]] as const) {
      try { const r = await rpc(url, method, [...params]); console.log(`  ${method}: ${r.error ? `error ${r.error.code} ${r.error.message}` : 'answers (result ' + (r.result === null ? 'null' : typeof r.result) + ')'}`) }
      catch (e) { console.log(`  ${method}: ${short(e)}`) }
    }
  }
}

async function send() {
  const account = privateKeyToAccount(key())
  const wc = createWalletClient({ account, chain, transport: http(RPC, { timeout: 60_000 }) })
  const payload = Buffer.alloc(PAYLOAD_PER_BLOB)
  let s = 0x9e3779b9
  for (let i = 0; i < payload.length; i++) { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; payload[i] = s & 0xff }
  const want = sha(payload)
  const blob = encodeBlob(payload)
  const [gasPrice, blobBase] = await Promise.all([pub.getGasPrice(), pub.getBlobBaseFee().catch(() => 1n)])
  const maxFeePerBlobGas = blobBase * 2n + 10n
  console.log(`gasPrice ${gasPrice} wei, blob base fee ${blobBase} wei`)

  let hash: Hex | undefined
  // Attempt 1: classic EIP-4844 wrapper (one proof per blob), what a Cancun-level client expects.
  try {
    const k = await getKzg()
    const kzg = {
      blobToKzgCommitment: (b: Uint8Array) => hexToBytes(k.blobToKZGCommitment(bytesToHex(b)) as Hex),
      computeBlobKzgProof: (b: Uint8Array, c: Uint8Array) => hexToBytes(k.computeBlobKZGProof(bytesToHex(b), bytesToHex(c)) as Hex),
    }
    hash = await wc.sendTransaction({ to: account.address, value: 0n, gas: 30_000n, maxFeePerGas: gasPrice * 2n, maxPriorityFeePerGas: gasPrice, blobs: [bytesToHex(blob)], kzg, maxFeePerBlobGas })
    console.log(`accepted with the classic wrapper (v0): ${hash}`)
  } catch (e) { console.log(`classic wrapper (v0) refused: ${short(e)}`) }

  // Attempt 2: PeerDAS wrapper (cell proofs), what an Osaka-level client expects.
  if (!hash) {
    try {
      const prep = await prepareBlob(blob)
      const { raw, txHash } = await buildBlobTx(account, { chainId: 97, nonce: await pub.getTransactionCount({ address: account.address, blockTag: 'pending' }), to: account.address, data: '0x', gas: 30_000n, maxFeePerGas: gasPrice * 2n, maxPriorityFeePerGas: gasPrice, maxFeePerBlobGas, blobs: [prep] })
      await pub.sendRawTransaction({ serializedTransaction: raw })
      hash = txHash
      console.log(`accepted with the PeerDAS wrapper (v1): ${hash}`)
    } catch (e) { console.log(`PeerDAS wrapper (v1) refused: ${short(e)}`) }
  }
  if (!hash) { console.log('\nRESULT: neither wrapper was accepted. Send me the two messages above.'); return }

  const rc = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 })
  console.log(`included in block ${rc.blockNumber}, status ${rc.status}, blobGasUsed ${(rc as { blobGasUsed?: bigint }).blobGasUsed}, blobGasPrice ${(rc as { blobGasPrice?: bigint }).blobGasPrice}`)
  const tx = await pub.getTransaction({ hash })
  const wantVh = (tx as { blobVersionedHashes?: Hex[] }).blobVersionedHashes?.[0]
  console.log(`on-chain versioned hash ${wantVh}`)

  console.log('\nReading the blob back:')
  let verified = 0
  for (const url of ENDPOINTS) {
    for (const [method, params] of [['eth_getBlobSidecars', ['0x' + rc.blockNumber.toString(16)]], ['eth_getBlobSidecarByTxHash', [hash, true]]] as const) {
      try {
        const r = await rpc(url, method, [...params])
        if (r.error) { console.log(`  ${url} ${method}: error ${r.error.code} ${r.error.message}`); continue }
        const blobs = findBlobs(r.result)
        if (!blobs.length) { console.log(`  ${url} ${method}: answered but no blob in it`); continue }
        const got = blobs[0]
        const vh = await versionedHashOfBlob(got)
        const same = vh.toLowerCase() === wantVh?.toLowerCase()
        const payloadOk = sha(decodeBlob(hexToBytes(got)).subarray(0, PAYLOAD_PER_BLOB)) === want
        console.log(`  ${url} ${method}: ${blobs.length} blob(s), versioned hash ${same ? 'MATCHES chain' : 'DIFFERS'}, payload ${payloadOk ? 'MATCHES' : 'DIFFERS'}`)
        if (same && payloadOk) verified++
      } catch (e) { console.log(`  ${url} ${method}: ${short(e)}`) }
    }
  }
  console.log(verified ? `\nRESULT: blob stored and read back over public RPC (${verified} method/endpoint combination(s) verified).` : '\nRESULT: blob was accepted on-chain but no public endpoint returned it. Send me this output.')
}

const cmd = process.argv[2]
if (cmd === 'check') await check()
else if (cmd === 'send') await send()
else { console.log('usage: npm run bsc-blob -- check | send'); process.exit(1) }
