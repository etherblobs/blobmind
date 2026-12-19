// Shared pieces for the Solana scripts: cluster connection, the ML-DSA-44 wallet, sending v2 transactions, faucet top-ups.
// Default cluster is Edgenet (about a week long). Override with SOL_RPC=https://... and SOL_WS=wss://...
import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import {
  airdropFactory, appendTransactionMessageInstructions, assertIsSendableTransaction, assertIsTransactionWithBlockhashLifetime,
  createKeyPairSignerFromPrivateKeyBytes, createSolanaRpc, createSolanaRpcSubscriptions, createTransactionMessage, createTypedSigner,
  getSignatureFromTransaction, getTransactionSize, lamports, ML_DSA_44_SIGNATURE_SCHEME, pipe, sendAndConfirmTransactionFactory, setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners, address,
  type AccountMeta, type AccountSignerMeta, type Address, type Instruction, type TransactionSigner,
} from '@solana/kit'

export const ENV = process.env.ENV_FILE ?? '.env.sol'
export const RPC = process.env.SOL_RPC ?? 'https://edgenet.solana.com'
export const WS = process.env.SOL_WS ?? RPC.replace(/^http/, 'ws')
export const rpc = createSolanaRpc(RPC)
const rpcSubs = createSolanaRpcSubscriptions(WS)
const sendAndConfirm = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions: rpcSubs })
const airdropper = airdropFactory({ rpc, rpcSubscriptions: rpcSubs })

export const LOADER = address('BPFLoaderUpgradeab1e11111111111111111111111')
export const SYSTEM = address('11111111111111111111111111111111')
export const BUFFER_META = 37 // 4 (enum) + 1 (option tag) + 32 (authority): data in a loader buffer starts after this

export type Ix = Instruction<string, readonly (AccountMeta | AccountSignerMeta)[]>
export const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
export const sol = (l: number | bigint) => (Number(l) / 1e9).toString()
export const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
export const u64 = (n: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const bal = async (a: Address) => (await rpc.getBalance(a, { commitment: 'confirmed' }).send()).value
export function short(e: unknown) {
  const x = e as { message?: string; context?: { logs?: string[] }; cause?: { message?: string; context?: { logs?: string[] } } }
  const logs = x?.cause?.context?.logs ?? x?.context?.logs
  const tail = Array.isArray(logs) && logs.length ? ' | program log: ' + logs.slice(-3).join(' / ').slice(0, 300) : ''
  return String(x?.cause?.message ?? x?.message ?? e).split('\n')[0].slice(0, 300) + tail
}

export function readSeed(): string {
  const m = existsSync(ENV) ? readFileSync(ENV, 'utf8').match(/^SOL_PQ_SEED=([0-9a-f]{64})\s*$/m) : null
  if (!m) { console.error('No wallet yet. Run: npm run sol -- wallet'); process.exit(1) }
  return m[1]
}

export async function loadSigner() {
  const keys = ml_dsa44.keygen(Uint8Array.from(Buffer.from(readSeed(), 'hex')))
  // For ML-DSA-44 the signature is bound to the signer's own address (FIPS 204 context), so a signature cannot be reused for another key.
  return createTypedSigner({
    publicKey: keys.publicKey,
    scheme: ML_DSA_44_SIGNATURE_SCHEME,
    sign: (message, context) => ml_dsa44.sign(message as Uint8Array, keys.secretKey, { context: context as Uint8Array }),
  })
}
export type Payer = Awaited<ReturnType<typeof loadSigner>>

/** A buffer account's key, derived from the wallet seed and its number. The same wallet always gets the same addresses, so a stopped upload can resume. */
export async function bufferSigner(index: number) {
  const key = createHash('sha256').update(`blobmind-solana-buffer:${readSeed()}:${index}`).digest()
  return createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(key))
}

type Blockhash = Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0]
let cachedHash: { value: Blockhash; at: number } | null = null
async function latestBlockhash(force = false): Promise<Blockhash> {
  if (!force && cachedHash && Date.now() - cachedHash.at < 15_000) return cachedHash.value // a blockhash lives about a minute; one lookup serves many transactions
  const { value } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()
  cachedHash = { value, at: Date.now() }
  return value
}

/** Build, sign (ML-DSA-44 fee payer, plus any other signers named in the instructions), send and wait. Returns id, size and time. */
export async function send(payer: Payer, instructions: Ix[], loadedBytes = 1024 * 1024, computeUnits = 200_000, retried = false): Promise<{ id: string; size: number; ms: number }> {
  try {
    const blockhash = await latestBlockhash()
    const message = pipe(
      createTransactionMessage({ version: 2 }),
      (m) => setTransactionMessageFeePayerSigner(payer as TransactionSigner, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      // v2 messages carry their limits; without a loaded-accounts size limit it defaults to 0 and everything fails.
      (m) => setTransactionMessageConfig({ computeUnitLimit: computeUnits, loadedAccountsDataSizeLimit: loadedBytes }, m),
      (m) => appendTransactionMessageInstructions(instructions, m),
    )
    const signed = await signTransactionMessageWithSigners(message)
    assertIsSendableTransaction(signed)
    assertIsTransactionWithBlockhashLifetime(signed)
    const t0 = Date.now()
    await sendAndConfirm(signed, { commitment: 'confirmed' })
    return { id: getSignatureFromTransaction(signed), size: getTransactionSize(signed), ms: Date.now() - t0 }
  } catch (e) {
    if (!retried && /blockhash/i.test(short(e))) { await latestBlockhash(true); return send(payer, instructions, loadedBytes, computeUnits, true) }
    throw e
  }
}

/** Ask the faucet for test SOL until the wallet holds at least `needed` lamports. */
export async function ensureFunds(who: Address, needed: bigint) {
  let have = await bal(who)
  while (have < needed) {
    const ask = needed - have > 1_000_000_000_000n ? 1_000_000_000_000n : needed - have + 1_000_000_000n
    process.stdout.write(`balance ${sol(have)} SOL, need ${sol(needed)}: asking the faucet for ${sol(ask)} SOL... `)
    try {
      await airdropper({ commitment: 'confirmed', lamports: lamports(ask), recipientAddress: who })
    } catch (e) { console.log(`failed: ${short(e)}`); throw new Error('The faucet refused. Try again later, or ask for less (the limit is about 10,000 SOL per hour).') }
    have = await bal(who)
    console.log(`ok, balance ${sol(have)} SOL`)
  }
}
