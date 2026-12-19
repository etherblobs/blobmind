// Experiment: can a model's bytes be stored on Solana, signed with a post-quantum key (ML-DSA-44), and what does it cost?
//   npm run sol -- wallet                    create a throwaway ML-DSA-44 key, saved in .env.sol (never printed)
//   npm run sol -- balance                   cluster, balance, and the rent Solana asks for 1 MB and for the 0.8B model
//   npm run sol -- airdrop [sol]             ask the cluster faucet for test SOL (default 5)
//   npm run sol -- memo [bytes,bytes,...]    method 1: data inside a transaction (Memo program), read back, compare sha256
//   npm run sol -- buffer [kb]               method 2: data inside an account (loader buffer), written in chunks, read back, compare sha256, then closed
// Every transaction is a v2 transaction (SIMD-0759) paid and signed by an ML-DSA-44 key. Needs a cluster that runs them: Edgenet.
// Default cluster is Edgenet (lives about 7 days). Override with SOL_RPC=https://... and SOL_WS=wss://...
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import {
  AccountRole, airdropFactory, appendTransactionMessageInstructions, assertIsSendableTransaction, assertIsTransactionWithBlockhashLifetime,
  createSolanaRpc, createSolanaRpcSubscriptions, createTransactionMessage, createTypedSigner, generateKeyPairSigner, getAddressEncoder,
  getSignatureFromTransaction, getTransactionEncoder, getTransactionSize, getTransactionSizeLimit, lamports, ML_DSA_44_SIGNATURE_SCHEME, pipe,
  sendAndConfirmTransactionFactory, setTransactionMessageConfig, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners, address,
  type AccountMeta, type AccountSignerMeta, type Address, type Instruction, type TransactionSigner,
} from '@solana/kit'

const ENV = process.env.ENV_FILE ?? '.env.sol'
const RPC = process.env.SOL_RPC ?? 'https://edgenet.solana.com'
const WS = process.env.SOL_WS ?? RPC.replace(/^http/, 'ws')
const rpc = createSolanaRpc(RPC)
const rpcSubs = createSolanaRpcSubscriptions(WS)
const sendAndConfirm = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions: rpcSubs })
const airdropper = airdropFactory({ rpc, rpcSubscriptions: rpcSubs })

const MEMO = address('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
const LOADER = address('BPFLoaderUpgradeab1e11111111111111111111111')
const SYSTEM = address('11111111111111111111111111111111')
const BUFFER_META = 37 // 4 (enum) + 1 (option tag) + 32 (authority)
const MODEL_BYTES = 532_517_120 // Qwen3.5-0.8B
const CHUNK = Number(process.env.CHUNK ?? 1200) // bytes per loader Write: the loader refuses instruction data over 1232 bytes (16 of them are headers)
const CONC = Number(process.env.CONC ?? 8) // writes in flight at once

type Ix = Instruction<string, readonly (AccountMeta | AccountSignerMeta)[]>
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const short = (e: unknown) => {
  const x = e as { message?: string; context?: { logs?: string[] }; cause?: { message?: string; context?: { logs?: string[] } } }
  const logs = x?.cause?.context?.logs ?? x?.context?.logs
  const tail = Array.isArray(logs) && logs.length ? ' | program log: ' + logs.slice(-3).join(' / ').slice(0, 300) : ''
  return String(x?.cause?.message ?? x?.message ?? e).split('\n')[0].slice(0, 300) + tail
}
const sol = (l: number | bigint) => (Number(l) / 1e9).toString()

async function loadSigner() {
  const m = existsSync(ENV) ? readFileSync(ENV, 'utf8').match(/^SOL_PQ_SEED=([0-9a-f]{64})\s*$/m) : null
  if (!m) { console.error('No wallet yet. Run: npm run sol -- wallet'); process.exit(1) }
  const keys = ml_dsa44.keygen(Uint8Array.from(Buffer.from(m[1], 'hex')))
  // For ML-DSA-44 the signature is bound to the signer's own address (FIPS 204 context), so a signature cannot be reused for another key.
  return createTypedSigner({
    publicKey: keys.publicKey,
    scheme: ML_DSA_44_SIGNATURE_SCHEME,
    sign: (message, context) => ml_dsa44.sign(message as Uint8Array, keys.secretKey, { context: context as Uint8Array }),
  })
}
type Payer = Awaited<ReturnType<typeof loadSigner>>

function payload(bytes: number, seed: number): Buffer {
  const out = Buffer.alloc(bytes)
  let s = (seed * 2654435761) >>> 0 || 1
  for (let i = 0; i < bytes; i++) { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; out[i] = s & 0xff }
  return out
}
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const u64 = (n: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }
const bal = async (a: Address) => (await rpc.getBalance(a, { commitment: 'confirmed' }).send()).value

/** Build, sign (ML-DSA-44 fee payer, plus any other signers named in the instructions), send and wait. Returns id, size and time. */
async function send(payer: Payer, instructions: Ix[], loadedBytes = 1024 * 1024, computeUnits = 200_000) {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()
  const message = pipe(
    createTransactionMessage({ version: 2 }),
    (m) => setTransactionMessageFeePayerSigner(payer as TransactionSigner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    // v2 messages carry their limits; without a loaded-accounts size limit it defaults to 0 and everything fails.
    (m) => setTransactionMessageConfig({ computeUnitLimit: computeUnits, loadedAccountsDataSizeLimit: loadedBytes }, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  )
  const signed = await signTransactionMessageWithSigners(message)
  const size = getTransactionSize(signed), limit = getTransactionSizeLimit(signed)
  assertIsSendableTransaction(signed)
  assertIsTransactionWithBlockhashLifetime(signed)
  const t0 = Date.now()
  await sendAndConfirm(signed, { commitment: 'confirmed' })
  return { id: getSignatureFromTransaction(signed), size, limit, ms: Date.now() - t0, wire: new Uint8Array(getTransactionEncoder().encode(signed)) }
}

async function wallet() {
  if (existsSync(ENV) && /^SOL_PQ_SEED=/m.test(readFileSync(ENV, 'utf8'))) { console.log(`${ENV} already has a wallet.\nYour address: ${(await loadSigner()).address}`); return }
  const prev = existsSync(ENV) ? readFileSync(ENV, 'utf8').replace(/\n?$/, '\n') : ''
  writeFileSync(ENV, `${prev}SOL_PQ_SEED=${randomBytes(32).toString('hex')}\n`)
  try { chmodSync(ENV, 0o600) } catch { /* not supported here */ }
  console.log(`Created a post-quantum (ML-DSA-44) test wallet. Its key is saved in ${ENV} (never share that file).`)
  console.log(`Your address: ${(await loadSigner()).address}`)
}

async function balance() {
  const me = await loadSigner()
  console.log(`rpc      ${RPC}`)
  try { console.log(`version  ${(await rpc.getVersion().send())['solana-core']}`) } catch (e) { console.log(`version  ${short(e)}`) }
  try { console.log(`slot     ${await rpc.getSlot({ commitment: 'confirmed' }).send()}`) } catch (e) { console.log(`slot     ${short(e)}`) }
  console.log(`address  ${me.address}   (derived from the ML-DSA-44 public key)`)
  try { console.log(`balance  ${sol(await bal(me.address))} SOL`) } catch (e) { console.log(`balance  ${short(e)}`) }
  try {
    const mb = await rpc.getMinimumBalanceForRentExemption(BigInt(1_000_000 + BUFFER_META)).send()
    console.log(`rent for 1 MB of account data      ${sol(mb)} SOL`)
    console.log(`rent for the 0.8B model (${(MODEL_BYTES / 1e6).toFixed(0)} MB)  about ${((Number(mb) / 1e9) * (MODEL_BYTES / 1e6)).toFixed(0)} SOL`)
  } catch (e) { console.log(`rent     ${short(e)}`) }
}

async function airdrop(amount: number) {
  const me = await loadSigner()
  try {
    await airdropper({ commitment: 'confirmed', lamports: lamports(BigInt(Math.round(amount * 1e9))), recipientAddress: me.address })
    console.log(`airdrop ${amount} SOL ok, balance ${sol(await bal(me.address))} SOL`)
  } catch (e) { console.log(`airdrop failed: ${short(e)}`) }
}

function indexOfBytes(hay: Uint8Array, needle: Uint8Array): number { return Buffer.from(hay).indexOf(Buffer.from(needle)) }

async function memo(sizes: number[]) {
  const me = await loadSigner()
  console.log(`address ${me.address}\nbalance ${sol(await bal(me.address))} SOL\n`)
  const rows: string[] = []
  for (const n of sizes) {
    const data = payload(n, n), text = Buffer.from(data.toString('base64')) // the Memo program only accepts UTF-8, so the bytes travel as base64
    process.stdout.write(`[${n} bytes, ${text.length} chars of memo] `)
    try {
      const before = await bal(me.address)
      const ix: Ix = { programAddress: MEMO, accounts: [{ address: me.address, role: AccountRole.READONLY_SIGNER, signer: me as TransactionSigner }], data: text }
      const r = await send(me, [ix], 1024 * 1024, 1_400_000) // the Memo program logs the text, which costs a lot of compute
      // Read it back from the chain, by transaction id, and look for the memo text inside the stored transaction.
      const fetched = await rpc.getTransaction(r.id as never, { commitment: 'confirmed', encoding: 'base64', maxSupportedTransactionVersion: 2 as never }).send()
      const stored = fetched ? Buffer.from((fetched.transaction as unknown as [string, string])[0], 'base64') : Buffer.alloc(0)
      const at = indexOfBytes(stored, text.subarray(0, 64))
      const back = at >= 0 ? Buffer.from(stored.subarray(at, at + text.length).toString('latin1'), 'latin1') : Buffer.alloc(0)
      const ok = back.length === text.length && sha(Buffer.from(back.toString(), 'base64')) === sha(data)
      const fee = before - (await bal(me.address))
      console.log(`${ok ? 'MATCH' : 'MISMATCH'}  tx ${r.size}/${r.limit} bytes  fee ${fee} lamports  ${r.ms} ms\n        ${r.id}`)
      rows.push(`${n} bytes: ${ok ? 'ok' : 'MISMATCH'}, tx ${r.size} bytes, fee ${fee} lamports`)
      if (!ok) break
    } catch (e) { console.log(`FAILED ${short(e)}`); rows.push(`${n} bytes: FAILED (${short(e)})`); break }
  }
  console.log('\nSummary\n' + rows.map((r) => '  ' + r).join('\n'))
}

// Loader-v3 buffer account: the same mechanism `solana program write-buffer` uses. Raw bytes, no UTF-8 limit.
async function buffer(kb: number) {
  const me = await loadSigner()
  const buf = await generateKeyPairSigner() // the new account signs its own creation with an ordinary Ed25519 key; v2 transactions mix schemes
  const bytes = Math.round(kb * 1024), data = payload(bytes, bytes), want = sha(data)
  const space = BUFFER_META + bytes
  const rent = await rpc.getMinimumBalanceForRentExemption(BigInt(space)).send()
  const loaded = Math.min(space + 128 * 1024, 64 * 1024 * 1024)
  console.log(`buffer ${buf.address}, ${bytes} bytes of data, rent ${sol(rent)} SOL, balance ${sol(await bal(me.address))} SOL`)
  const enc = getAddressEncoder()
  try {
    const create: Ix = {
      programAddress: SYSTEM,
      accounts: [
        { address: me.address, role: AccountRole.WRITABLE_SIGNER, signer: me as TransactionSigner },
        { address: buf.address, role: AccountRole.WRITABLE_SIGNER, signer: buf },
      ],
      data: Buffer.concat([u32(0), u64(rent), u64(space), Buffer.from(enc.encode(LOADER))]),
    }
    const init: Ix = {
      programAddress: LOADER,
      accounts: [{ address: buf.address, role: AccountRole.WRITABLE }, { address: me.address, role: AccountRole.READONLY }],
      data: u32(0),
    }
    const r = await send(me, [create, init], loaded)
    console.log(`buffer created (tx ${r.size} bytes, ${r.ms} ms)`)
  } catch (e) { console.log(`create FAILED: ${short(e)}`); return }

  let txs = 0, biggest = 0, failed = ''
  const t0 = Date.now(), fee0 = await bal(me.address)
  const offsets: number[] = []
  for (let o = 0; o < bytes; o += CHUNK) offsets.push(o)
  for (let i = 0; i < offsets.length && !failed; i += CONC) {
    await Promise.all(offsets.slice(i, i + CONC).map(async (offset) => {
      const part = data.subarray(offset, Math.min(offset + CHUNK, bytes))
      const w: Ix = {
        programAddress: LOADER,
        accounts: [{ address: buf.address, role: AccountRole.WRITABLE }, { address: me.address, role: AccountRole.READONLY_SIGNER, signer: me as TransactionSigner }],
        data: Buffer.concat([u32(1), u32(offset), u64(part.length), part]),
      }
      try {
        const r = await send(me, [w], loaded)
        biggest = Math.max(biggest, r.size); txs++
      } catch (e) { failed ||= `write FAILED at offset ${offset} with chunk ${CHUNK}: ${short(e)}` }
    }))
    process.stdout.write(`\r  written ${Math.min(i + CONC, offsets.length)}/${offsets.length} chunks`)
  }
  const fees = fee0 - (await bal(me.address))
  console.log(`\n${failed || 'all chunks written'}`)
  console.log(`${txs} transactions (largest ${biggest} bytes), ${((Date.now() - t0) / 1000).toFixed(1)} s, fees ${fees} lamports`)
  if (!failed) {
    const info = await rpc.getAccountInfo(buf.address, { commitment: 'confirmed', encoding: 'base64' }).send()
    const raw = info.value ? Buffer.from(info.value.data[0], 'base64') : Buffer.alloc(0)
    const back = raw.subarray(BUFFER_META)
    console.log(`read back ${back.length} bytes: ${back.length === bytes && sha(back) === want ? 'MATCH' : 'MISMATCH'}`)
  }
  const before = await bal(me.address)
  try {
    const close: Ix = {
      programAddress: LOADER,
      accounts: [
        { address: buf.address, role: AccountRole.WRITABLE },
        { address: me.address, role: AccountRole.WRITABLE_SIGNER, signer: me as TransactionSigner },
        { address: me.address, role: AccountRole.READONLY_SIGNER, signer: me as TransactionSigner },
      ],
      data: u32(5),
    }
    await send(me, [close], loaded)
    console.log(`closed the buffer, rent refunded: about ${sol((await bal(me.address)) - before)} SOL`)
  } catch (e) { console.log(`close FAILED: ${short(e)} (the buffer is still there, rent locked)`) }
}

const [cmd, arg] = process.argv.slice(2)
if (cmd === 'wallet') await wallet()
else if (cmd === 'balance') await balance()
else if (cmd === 'airdrop') await airdrop(Number(arg ?? 5))
else if (cmd === 'memo') await memo((arg ?? '512,1024,2048,3000').split(',').map(Number).filter((n) => n > 0))
else if (cmd === 'buffer') await buffer(Number(arg ?? 20))
else { console.log('usage: npm run sol -- wallet | balance | airdrop [sol] | memo [bytes,...] | buffer [kb]'); process.exit(1) }
