// Store a whole model file on Solana (Edgenet by default), as account data, signed with an ML-DSA-44 key.
//   npm run sol-upload -- <model.gguf> [--name qwen3.5-0.8b]
// The file is cut into accounts of ACCOUNT_BYTES (default 1,000,000 bytes), each written in CHUNK-byte pieces (the loader allows 1,200).
// It can be stopped and started again at any time: account addresses come from the wallet seed, and a re-run only writes the pieces that are missing.
// When it finishes it checks every account against the file and writes solana-manifest-<name>.json, which is all `npm run sol-fetch` needs to rebuild the file.
// Env: CONC (writes in flight, default 32), CHUNK (default 1200), ACCOUNT_BYTES (default 1000000), plus SOL_RPC / SOL_WS / ENV_FILE.
import { closeSync, createReadStream, openSync, readSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { AccountRole, getAddressEncoder, type Address, type TransactionSigner } from '@solana/kit'
import { BUFFER_META, LOADER, RPC, SYSTEM, bal, bufferSigner, ensureFunds, loadSigner, rpc, send, short, sleep, sol, sha, u32, u64, type Ix } from './lib.js'

const CONC = Number(process.env.CONC ?? 32)
const CHUNK = Number(process.env.CHUNK ?? 1200)
const ACCOUNT_BYTES = Number(process.env.ACCOUNT_BYTES ?? 1_000_000)
const FEE = 5000n // lamports per transaction on this cluster (measured)

const args = process.argv.slice(2)
const nameAt = args.indexOf('--name')
const name = nameAt >= 0 ? args[nameAt + 1] : 'model'
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--name')
if (!file) { console.error('usage: npm run sol-upload -- <model.gguf> [--name qwen3.5-0.8b]'); process.exit(1) }

const size = statSync(file).size
const nAcc = Math.ceil(size / ACCOUNT_BYTES)
const lenOf = (i: number) => Math.min(ACCOUNT_BYTES, size - i * ACCOUNT_BYTES)
const fd = openSync(file, 'r')
const readPart = (pos: number, len: number) => { const b = Buffer.alloc(len); readSync(fd, b, 0, len, pos); return b }

async function fileSha(): Promise<string> {
  const h = createHash('sha256')
  for await (const c of createReadStream(file!)) h.update(c as Buffer)
  return h.digest('hex')
}
const bar = (done: number, total: number, extra = '') => process.stdout.write(`\r  ${done}/${total} (${((done / total) * 100).toFixed(1)}%) ${extra}   `)

/** Run `work` over `items` with at most `n` running at once. Items that throw are returned. */
async function pool<T>(items: T[], n: number, work: (x: T) => Promise<void>, tick?: () => void): Promise<T[]> {
  const failed: T[] = []
  let next = 0
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const item = items[next++]
      let ok = false
      for (let attempt = 1; attempt <= 4 && !ok; attempt++) {
        try { await work(item); ok = true } catch { await sleep(400 * attempt) }
      }
      if (!ok) failed.push(item)
      tick?.()
    }
  }))
  return failed
}

async function main() {
  const me = await loadSigner()
  console.log(`file     ${file} (${size} bytes)`)
  console.log(`cluster  ${RPC}`)
  console.log(`wallet   ${me.address}`)
  process.stdout.write('hashing the file... ')
  const want = await fileSha()
  console.log(want)
  console.log(`plan     ${nAcc} accounts of up to ${ACCOUNT_BYTES} bytes, ${Math.ceil(size / CHUNK)} writes of up to ${CHUNK} bytes, ${CONC} at a time`)

  // 1. which accounts exist already?
  const signers = await Promise.all(Array.from({ length: nAcc }, (_, i) => bufferSigner(i)))
  const exists: boolean[] = []
  for (let i = 0; i < nAcc; i += 100) {
    const r = await rpc.getMultipleAccounts(signers.slice(i, i + 100).map((s) => s.address), { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' }).send()
    r.value.forEach((v) => exists.push(v !== null))
  }
  const missing = exists.map((e, i) => (e ? -1 : i)).filter((i) => i >= 0)
  console.log(`accounts ${nAcc - missing.length} exist, ${missing.length} to create`)

  // 2. money: rent for the new accounts plus a fee for every write
  const rentOf = new Map<number, bigint>()
  for (const i of missing) { const len = BigInt(BUFFER_META + lenOf(i)); if (!rentOf.has(Number(len))) rentOf.set(Number(len), await rpc.getMinimumBalanceForRentExemption(len).send()) }
  const rentTotal = missing.reduce((a, i) => a + rentOf.get(BUFFER_META + lenOf(i))!, 0n)
  const need = rentTotal + FEE * BigInt(Math.ceil(size / CHUNK) + nAcc * 3) + 2_000_000_000n
  console.log(`money    rent for new accounts ${sol(rentTotal)} SOL (refundable if an account is closed), fees about ${sol(FEE * BigInt(Math.ceil(size / CHUNK)))} SOL`)
  await ensureFunds(me.address, need)

  // 3. create the missing accounts
  if (missing.length) {
    console.log('creating accounts')
    const enc = getAddressEncoder()
    let done = 0
    const bad = await pool(missing, 8, async (i) => {
      const buf = signers[i], space = BUFFER_META + lenOf(i), rent = rentOf.get(space)!
      const create: Ix = {
        programAddress: SYSTEM,
        accounts: [{ address: me.address, role: AccountRole.WRITABLE_SIGNER, signer: me as TransactionSigner }, { address: buf.address, role: AccountRole.WRITABLE_SIGNER, signer: buf }],
        data: Buffer.concat([u32(0), u64(rent), u64(space), Buffer.from(enc.encode(LOADER))]),
      }
      const init: Ix = { programAddress: LOADER, accounts: [{ address: buf.address, role: AccountRole.WRITABLE }, { address: me.address, role: AccountRole.READONLY }], data: u32(0) }
      try { await send(me, [create, init], space + 128 * 1024) } catch (e) {
        // it may have been created by an attempt whose answer we missed
        const r = await rpc.getAccountInfo(buf.address, { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' }).send()
        if (!r.value) throw e
      }
    }, () => bar(++done, missing.length))
    console.log()
    if (bad.length) { console.error(`could not create ${bad.length} accounts. Run the same command again.`); process.exit(2) }
  }

  // 4. work out which pieces still need writing (a new account is all zeros, so every piece; an old one is compared piece by piece)
  const todo: { acc: number; off: number }[] = []
  const wasNew = new Set(missing)
  for (let i = 0; i < nAcc; i++) {
    const len = lenOf(i)
    let have: Buffer | null = null
    if (!wasNew.has(i)) {
      const r = await rpc.getAccountInfo(signers[i].address, { encoding: 'base64', dataSlice: { offset: BUFFER_META, length: len }, commitment: 'confirmed' }).send()
      have = r.value ? Buffer.from(r.value.data[0], 'base64') : null
    }
    const mine = readPart(i * ACCOUNT_BYTES, len)
    for (let off = 0; off < len; off += CHUNK) {
      const n = Math.min(CHUNK, len - off)
      if (!have || have.length < off + n || Buffer.compare(have.subarray(off, off + n), mine.subarray(off, off + n)) !== 0) todo.push({ acc: i, off })
    }
  }
  console.log(`writes   ${todo.length} pieces to write (${Math.ceil(size / CHUNK) - todo.length} already there)`)

  // 5. write
  const t0 = Date.now()
  let written = 0
  const writeOne = async (t: { acc: number; off: number }) => {
    const len = lenOf(t.acc), n = Math.min(CHUNK, len - t.off)
    const part = readPart(t.acc * ACCOUNT_BYTES + t.off, n)
    const w: Ix = {
      programAddress: LOADER,
      accounts: [{ address: signers[t.acc].address, role: AccountRole.WRITABLE }, { address: me.address, role: AccountRole.READONLY_SIGNER, signer: me as TransactionSigner }],
      data: Buffer.concat([u32(1), u32(t.off), u64(n), part]),
    }
    await send(me, [w], BUFFER_META + len + 128 * 1024)
  }
  const eta = () => { const s = (Date.now() - t0) / 1000, rate = written / Math.max(s, 1), left = (todo.length - written) / Math.max(rate, 0.01); return `${rate.toFixed(1)} writes/s, about ${left > 3600 ? (left / 3600).toFixed(1) + ' h' : Math.ceil(left / 60) + ' min'} left` }
  let failed = await pool(todo, CONC, writeOne, () => { written++; if (written % 25 === 0) bar(written, todo.length, eta()) })
  console.log()
  for (let round = 1; failed.length && round <= 3; round++) {
    console.log(`retrying ${failed.length} pieces that failed (round ${round})`)
    await sleep(3000)
    failed = await pool(failed, 8, writeOne)
  }
  if (failed.length) { console.error(`${failed.length} pieces still failing. Nothing is lost: run the same command again to continue.`); process.exit(2) }
  console.log(`written  ${todo.length} pieces in ${((Date.now() - t0) / 1000 / 60).toFixed(1)} min, fees about ${sol(FEE * BigInt(todo.length))} SOL`)

  // 6. check every account against the file
  console.log('checking every account against the file')
  let ok = 0, bad = 0, done = 0
  await pool(Array.from({ length: nAcc }, (_, i) => i), 8, async (i) => {
    const r = await rpc.getAccountInfo(signers[i].address, { encoding: 'base64', dataSlice: { offset: BUFFER_META, length: lenOf(i) }, commitment: 'confirmed' }).send()
    const back = r.value ? Buffer.from(r.value.data[0], 'base64') : Buffer.alloc(0)
    if (sha(back) === sha(readPart(i * ACCOUNT_BYTES, lenOf(i)))) ok++; else bad++
  }, () => bar(++done, nAcc))
  console.log(`\n${ok} accounts match, ${bad} do not`)
  if (bad) { console.error('Run the same command again: it will rewrite the pieces that differ.'); process.exit(2) }

  const manifest = {
    name, bytes: size, sha256: want, cluster: RPC, createdAt: new Date().toISOString(), authority: me.address, loader: LOADER,
    dataOffset: BUFFER_META, accountBytes: ACCOUNT_BYTES, accounts: signers.map((s, i) => ({ address: s.address as Address, offset: i * ACCOUNT_BYTES, length: lenOf(i) })),
  }
  const out = `solana-manifest-${name}.json`
  writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n')
  console.log(`\nDONE. The whole file is stored on ${RPC}.`)
  console.log(`manifest ${out}   sha256 ${want}`)
  console.log(`balance  ${sol(await bal(me.address))} SOL (the rest is locked as rent)`)
  console.log(`Rebuild it from the chain with: npm run sol-fetch -- ${out} --out rebuilt.gguf`)
  closeSync(fd)
}

main().catch((e) => { console.error(`\nstopped: ${short(e)}`); process.exit(1) })
