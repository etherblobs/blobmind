import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createBlob4844TxFromSerializedNetworkWrapper } from '@ethereumjs/tx'
import { hexToBytes as ejsHexToBytes } from '@ethereumjs/util'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { encodeFunctionData, type Hex } from 'viem'
import { BeaconClient } from '../src/lib/beacon.js'
import { buildBlobTx } from '../src/lib/blobtx.js'
import { encodeBlob, blobCountFor, payloadLength } from '../src/lib/codec.js'
import { PAYLOAD_PER_BLOB } from '../src/lib/constants.js'
import { openRead, readPayload, sha256File } from '../src/lib/fileio.js'
import { getKzg, prepareBlob, type PreparedBlob } from '../src/lib/kzg.js'
import { assembleModel, BlobsMissingError } from '../src/lib/assemble.js'
import { registryAbi, rollingRoot, type BlobRefInfo, type ModelInfo } from '../src/lib/registry.js'

const dir = mkdtempSync(join(tmpdir(), 'blobmodel-'))
const SLOT = 123_456
let file: string
let total: number
let prepared: PreparedBlob[]
let model: ModelInfo
let refs: BlobRefInfo[]

before(async () => {
  total = 2 * PAYLOAD_PER_BLOB + 1234 // 3 blobs, last one partial
  file = join(dir, 'tiny.gguf')
  writeFileSync(file, randomBytes(total))
  const fh = await openRead(file)
  prepared = []
  for (let i = 0; i < blobCountFor(total); i++) prepared.push(await prepareBlob(encodeBlob(await readPayload(fh, i, total))))
  await fh.close()
  refs = prepared.map((p, i) => ({ index: i, versionedHash: p.versionedHash, slot: SLOT, blockNumber: 1, generation: 1 }))
  model = {
    owner: '0x0000000000000000000000000000000000000001',
    status: 2,
    codec: 1,
    blobCount: 3,
    blobsRegistered: 3,
    bytesPerBlob: PAYLOAD_PER_BLOB,
    totalBytes: BigInt(total),
    fileSha256: await sha256File(file),
    manifestRoot: rollingRoot(refs.map((r) => r.versionedHash)),
    name: 'tiny',
  }
})

test('blob tx: EIP-7594 wrapper (v1, cell proofs) parses and verifies in an independent implementation', async () => {
  const account = privateKeyToAccount(generatePrivateKey())
  const data = encodeFunctionData({ abi: registryAbi(), functionName: 'postBlobs', args: [1n, 0, 3n] })
  const to = '0x00000000000000000000000000000000deadbeef' as Hex
  const { raw } = await buildBlobTx(account, {
    chainId: 1, nonce: 7, to, data, gas: 450_000n,
    maxFeePerGas: 3_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n, maxFeePerBlobGas: 5n,
    blobs: prepared,
  })
  assert.ok(raw.startsWith('0x03'))
  const kzg = await getKzg()
  const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka, customCrypto: { kzg: kzg as any } })
  // ethereumjs checks: wrapper version, counts, commitment->hash, cell-proof batch verification, signature
  const tx = createBlob4844TxFromSerializedNetworkWrapper(ejsHexToBytes(raw), { common })
  assert.equal(tx.getSenderAddress().toString().toLowerCase(), account.address.toLowerCase())
  assert.equal(tx.to?.toString().toLowerCase(), to)
  assert.deepEqual(tx.blobVersionedHashes, prepared.map((p) => p.versionedHash))
  assert.equal(tx.blobs?.length, 3)
  assert.equal(tx.kzgProofs?.length, 3 * 128)
})

// ---------- mock beacon node ----------
type Mode = 'modern' | 'legacy-only' | 'pruned' | 'lying' | 'supernode-required'
let server: Server
let mode: Mode = 'modern'
let url: string
const reqLog: string[] = []

before(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url!, 'http://x')
    reqLog.push(u.pathname + u.search)
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const m = u.pathname.match(/^\/eth\/v1\/beacon\/(blobs|blob_sidecars)\/(\d+)$/)
    if (!m) return json(404, {})
    const [, kind, slot] = m
    if (mode === 'supernode-required') return json(503, { message: 'not enough columns' })
    if (mode === 'pruned' || Number(slot) !== SLOT) return json(404, {})
    // lying node: returns a different (valid-looking) blob for every request
    const all = mode === 'lying' ? prepared.map(() => '0x' + Buffer.from(encodeBlob(randomBytes(100))).toString('hex')) : prepared.map((p) => p.blob)
    if (kind === 'blobs') {
      if (mode === 'legacy-only') return json(404, {})
      // the node returns blobs in block order, not query order, and ignores nothing
      const want = u.searchParams.getAll('versioned_hashes')
      const keep = all.filter((_, i) => want.length === 0 || want.includes(prepared[i].versionedHash))
      return json(200, { execution_optimistic: false, finalized: true, data: keep })
    }
    return json(200, { data: all.map((blob, i) => ({ index: String(i), blob, kzg_commitment: prepared[i].commitment })) })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as any).port}`
})
after(() => server.close())

const out = (n: string) => join(dir, n)

test('assemble via /blobs: byte-exact file, sha256 verified, one request for the whole slot', async () => {
  mode = 'modern'; reqLog.length = 0
  await assembleModel({ model, refs, source: new BeaconClient(url), outPath: out('a.gguf') })
  assert.deepEqual(readFileSync(out('a.gguf')), readFileSync(file))
  assert.equal(reqLog.length, 1)
  assert.match(reqLog[0], /\/eth\/v1\/beacon\/blobs\/123456$/)
})

test('falls back to deprecated /blob_sidecars when /blobs is unavailable', async () => {
  mode = 'legacy-only'; reqLog.length = 0
  await assembleModel({ model, refs, source: new BeaconClient(url), outPath: out('b.gguf') })
  assert.deepEqual(readFileSync(out('b.gguf')), readFileSync(file))
  assert.ok(reqLog.some((r) => r.includes('blob_sidecars')))
})

test('pruned blobs surface as BlobsMissingError (not a corrupt file)', async () => {
  mode = 'pruned'
  await assert.rejects(assembleModel({ model, refs, source: new BeaconClient(url), outPath: out('c.gguf') }), (e: any) => e instanceof BlobsMissingError && e.missing.length === 3)
})

test('a lying beacon node cannot inject data: hashes are recomputed locally', async () => {
  mode = 'lying'
  await assert.rejects(assembleModel({ model, refs, source: new BeaconClient(url), outPath: out('d.gguf') }), BlobsMissingError)
})

test('503 from a non-supernode gives an actionable error', async () => {
  mode = 'supernode-required'
  await assert.rejects(assembleModel({ model, refs, source: new BeaconClient(url, { retries: 0 }), outPath: out('e.gguf') }), /supernode/)
})

test('inconsistent manifest from RPC is rejected before any download', async () => {
  mode = 'modern'
  const tampered = refs.map((r, i) => (i === 1 ? { ...r, versionedHash: refs[0].versionedHash } : r))
  await assert.rejects(assembleModel({ model, refs: tampered, source: new BeaconClient(url), outPath: out('f.gguf') }), /manifestRoot mismatch/)
})

test('wrong on-chain file hash is caught at the end', async () => {
  mode = 'modern'
  await assert.rejects(assembleModel({ model: { ...model, fileSha256: `0x${'11'.repeat(32)}` }, refs, source: new BeaconClient(url), outPath: out('g.gguf') }), /sha256 mismatch/)
})

test('payload lengths match the file layout', () => {
  assert.equal(payloadLength(2, total), 1234)
})

import { evaluateTrust, type AttestationInfo } from '../src/lib/attest.js'
test('trust gate: only trusted attesters count, flags win, endorsements must match current weights', () => {
  const root = ('0x' + 'aa'.repeat(32)) as `0x${string}`
  const other = ('0x' + 'bb'.repeat(32)) as `0x${string}`
  const A = '0x00000000000000000000000000000000000000a1' as const
  const B = '0x00000000000000000000000000000000000000b2' as const
  const X = '0x00000000000000000000000000000000000000c3' as const
  const att = (attester: any, verdict: any, manifestRoot = root): AttestationInfo => ({ attester, verdict, revision: 1, updatedAt: 1, manifestRoot, reportHash: root })
  assert.equal(evaluateTrust([att(X, 'endorse')], [A], root).ok, false) // stranger ignored
  assert.equal(evaluateTrust([att(A, 'endorse')], [A], root).ok, true)
  assert.equal(evaluateTrust([att(A, 'endorse'), att(B, 'flag')], [A, B], root).ok, false) // any trusted flag blocks
  assert.equal(evaluateTrust([att(X, 'flag'), att(A, 'endorse')], [A], root).ok, true) // stranger's flag is not in my list
  assert.equal(evaluateTrust([att(A, 'endorse', other)], [A], root).ok, false) // about different weights
  assert.equal(evaluateTrust([att(A, 'endorse'), att(B, 'none')], [A, B], root, 2).ok, false) // needs 2
  assert.equal(evaluateTrust([att(A, 'endorse'), att(B, 'endorse')], [A, B], root, 2).ok, true)
})

test('an interrupted download resumes: only the missing blobs are requested again', async () => {
  mode = 'modern'
  const real = new BeaconClient(url)
  const asked: number[] = []
  // run 1: the node only returns the first blob of the slot (simulates a partial failure)
  const partial = { getBlobs: async (slot: number, hashes: any[]) => { const m = await real.getBlobs(slot, hashes); return new Map([...m].slice(0, 1)) } }
  await assert.rejects(assembleModel({ model, refs, source: partial as any, outPath: out('r.gguf') }), BlobsMissingError)
  assert.ok(existsSync(out('r.gguf.part.json')))
  // run 2: full node; it must be asked only for the blobs that are still missing
  const full = { getBlobs: async (slot: number, hashes: any[]) => { asked.push(hashes.length); return real.getBlobs(slot, hashes) } }
  await assembleModel({ model, refs, source: full as any, outPath: out('r.gguf') })
  assert.deepEqual(asked, [refs.length - 1])
  assert.deepEqual(readFileSync(out('r.gguf')), readFileSync(file))
  assert.ok(!existsSync(out('r.gguf.part.json')))
})

test('a slot that keeps timing out gives a "run it again" message instead of crashing', async () => {
  const dead = { getBlobs: async () => { throw new Error('The operation was aborted due to timeout') } }
  await assert.rejects(assembleModel({ model, refs, source: dead as any, outPath: out('t.gguf'), retryDelayMs: 1 }), /run the same command again/)
})
