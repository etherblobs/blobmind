import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { encodeFunctionData, keccak256, toHex, type Hex } from 'viem'
import { Harness } from './helpers/evm.js'
import { rollingRoot } from '../src/lib/registry.js'
import { PAYLOAD_PER_BLOB, RETENTION_SLOTS } from '../src/lib/constants.js'

const art = (n: string) => JSON.parse(readFileSync(new URL(`../artifacts/${n}.json`, import.meta.url), 'utf8'))
const REG = art('BlobModelRegistry')
const WAL = art('ContractWallet')

const GENESIS = 1_797_247_200n
const alice = '0x00000000000000000000000000000000000a11ce' as Hex
const bob = '0x0000000000000000000000000000000000000b0b' as Hex
const carol = '0x000000000000000000000000000000000000ca01' as Hex
const vh = (n: number): Hex => `0x01${n.toString(16).padStart(62, '0')}` as Hex // fake versioned hash, version byte 0x01
const SHA = keccak256('0x1234')

let h: Harness
let reg: Hex

const enc = (fn: string, args: unknown[]) => encodeFunctionData({ abi: REG.abi, functionName: fn, args })
const callReg = (from: Hex, fn: string, args: unknown[], o: { value?: bigint; blobHashes?: Hex[] } = {}) =>
  h.call(from, reg, enc(fn, args), { ...o, abi: REG.abi })

async function newModel(owner: Hex, blobs = 4) {
  const total = BigInt(PAYLOAD_PER_BLOB) * BigInt(blobs - 1) + 5n
  const r = await callReg(owner, 'createModel', ['tiny', total, SHA, blobs])
  assert.ok(r.ok, r.revert)
  return BigInt(h.parse(r.logs, REG.abi, 'ModelCreated')[0].args.modelId)
}

before(async () => {
  h = await Harness.create(GENESIS + 12n * 5000n)
  for (const a of [alice, bob, carol]) await h.fund(a, 10n ** 20n)
  reg = await h.deploy(alice, (REG.bytecode + [GENESIS, 12n].map((x) => x.toString(16).padStart(64, '0')).join('')) as Hex)
})

test('createModel validates blobCount against totalBytes', async () => {
  const bad = await callReg(alice, 'createModel', ['x', BigInt(PAYLOAD_PER_BLOB) * 3n, SHA, 4])
  assert.equal(bad.revert, 'BadParams()')
  const ok = await callReg(alice, 'createModel', ['x', BigInt(PAYLOAD_PER_BLOB) * 3n, SHA, 3])
  assert.ok(ok.ok, ok.revert)
})

test('append in two transactions -> Ready, rolling root and slot derived on-chain', async () => {
  const id = await newModel(alice, 4)
  h.advance(12)
  const r1 = await callReg(alice, 'postBlobs', [id, 0, 3n], { blobHashes: [vh(1), vh(2), vh(3)] })
  assert.ok(r1.ok, r1.revert)
  const posted = h.parse(r1.logs, REG.abi, 'BlobPosted')
  assert.equal(posted.length, 3)
  const expectSlot = (h.timestamp - GENESIS) / 12n
  assert.equal(BigInt(posted[0].args.slot), expectSlot)
  console.log(`  gas for 3-blob append: ${r1.gas}`)

  h.advance(12)
  const r2 = await callReg(alice, 'postBlobs', [id, 3, 1n], { blobHashes: [vh(4)] })
  assert.ok(r2.ok, r2.revert)
  assert.equal(h.parse(r2.logs, REG.abi, 'ModelReady').length, 1)

  const m: any = await h.call(alice, reg, enc('getModel', [id]), { abi: REG.abi })
  assert.ok(m.ok)
  // manifestRoot must equal the off-chain recomputation the fetcher performs
  const refsRet = await h.call(alice, reg, enc('getBlobRefs', [id, 0, 10]), { abi: REG.abi })
  assert.ok(refsRet.ok)
  assert.ok(m.ret.includes(rollingRoot([vh(1), vh(2), vh(3), vh(4)]).slice(2)))
})

test('upload rules: gap, wrong count, extra/missing blob, out of range, non-owner', async () => {
  const id = await newModel(alice, 4)
  h.advance(12)
  assert.match((await callReg(alice, 'postBlobs', [id, 1, 1n], { blobHashes: [vh(9)] })).revert!, /GapInUpload\(1,0\)/)
  assert.match((await callReg(alice, 'postBlobs', [id, 0, 2n], { blobHashes: [vh(9)] })).revert!, /MissingBlob\(1\)/)
  assert.match((await callReg(alice, 'postBlobs', [id, 0, 1n], { blobHashes: [vh(9), vh(8)] })).revert!, /ExtraBlob\(1\)/)
  assert.match((await callReg(alice, 'postBlobs', [id, 0, 1n])).revert!, /MissingBlob\(0\)/) // no blobs at all
  assert.match((await callReg(alice, 'postBlobs', [id, 3, 2n], { blobHashes: [vh(9), vh(8)] })).revert!, /OutOfRange/)
  assert.match((await callReg(alice, 'postBlobs', [id, 0, 7n], { blobHashes: Array(7).fill(vh(1)) })).revert!, /BadCount/)
  assert.match((await callReg(bob, 'postBlobs', [id, 0, 1n], { blobHashes: [vh(9)] })).revert!, /NotOwner/)
})

test('refresh keeps the hash, moves the slot, bumps generation; wrong bytes are rejected', async () => {
  const id = await newModel(alice, 2)
  h.advance(12)
  assert.ok((await callReg(alice, 'postBlobs', [id, 0, 2n], { blobHashes: [vh(5), vh(6)] })).ok)
  const firstSlot = (h.timestamp - GENESIS) / 12n

  // before expiry it is retrievable; after RETENTION_SLOTS it is not
  const retrievable = async (i: number) => (await h.call(alice, reg, enc('isRetrievable', [id, i]), { abi: REG.abi })).ret.endsWith('1')
  assert.equal(await retrievable(0), true)
  h.advance(12 * (RETENTION_SLOTS + 1))
  assert.equal(await retrievable(0), false)

  assert.match((await callReg(alice, 'postBlobs', [id, 0, 1n], { blobHashes: [vh(99)] })).revert!, /HashMismatch\(0\)/)
  const r = await callReg(alice, 'postBlobs', [id, 0, 2n], { blobHashes: [vh(5), vh(6)] })
  assert.ok(r.ok, r.revert)
  const ev = h.parse(r.logs, REG.abi, 'BlobPosted')
  assert.equal(Number(ev[0].args.generation), 2)
  assert.ok(BigInt(ev[0].args.slot) > firstSlot + BigInt(RETENTION_SLOTS))
  assert.equal(await retrievable(0), true)
})

test('post-quantum shape: a contract account (no EOA assumption, tx.origin != msg.sender) can own and use the registry', async () => {
  const wallet = await h.deploy(bob, (WAL.bytecode + bob.slice(2).padStart(64, '0')) as Hex)
  const viaWallet = (to: Hex, data: Hex, o: { value?: bigint; blobHashes?: Hex[] } = {}) =>
    h.call(bob, wallet, encodeFunctionData({ abi: WAL.abi, functionName: 'execute', args: [to, o.value ?? 0n, data] }), { ...o, abi: [...WAL.abi, ...REG.abi] })
  await h.fund(wallet, 10n ** 18n)

  const total = BigInt(PAYLOAD_PER_BLOB) + 1n
  const c = await viaWallet(reg, enc('createModel', ['pq', total, SHA, 2]))
  assert.ok(c.ok, c.revert)
  const id = BigInt(h.parse(c.logs, REG.abi, 'ModelCreated')[0].args.modelId)
  assert.equal(h.parse(c.logs, REG.abi, 'ModelCreated')[0].args.owner.toLowerCase(), wallet.toLowerCase())

  h.advance(12)
  assert.ok((await viaWallet(reg, enc('postBlobs', [id, 0, 2n]), { blobHashes: [vh(21), vh(22)] })).ok)
  // an EOA that is not the wallet cannot touch it
  assert.match((await callReg(bob, 'postBlobs', [id, 0, 1n], { blobHashes: [vh(21)] })).revert!, /NotOwner/)

  const p = await viaWallet(reg, enc('submitPrompt', [id, toHex('hello'), 16, 0, 1]), { value: 1000n })
  assert.ok(p.ok, p.revert)
  const ev = h.parse(p.logs, REG.abi, 'PromptSubmitted')[0]
  assert.equal(ev.args.requester.toLowerCase(), wallet.toLowerCase())
})

test('prompt queue: submit, fulfil (worker only), tip pull-payment, cancel after delay', async () => {
  const id = await newModel(alice, 1)
  h.advance(12)
  // model with 1 blob: need totalBytes <= PAYLOAD; newModel(…,1) gives total = 5 bytes
  assert.ok((await callReg(alice, 'postBlobs', [id, 0, 1n], { blobHashes: [vh(31)] })).ok)

  const notReady = await newModel(alice, 2)
  assert.match((await callReg(carol, 'submitPrompt', [notReady, toHex('x'), 8, 0, 0])).revert!, /ModelNotReady/)

  const sub = await callReg(carol, 'submitPrompt', [id, toHex('2+2='), 8, 0, 7], { value: 5_000n })
  assert.ok(sub.ok, sub.revert)
  const pid = BigInt(h.parse(sub.logs, REG.abi, 'PromptSubmitted')[0].args.promptId)

  assert.match((await callReg(bob, 'fulfillPrompt', [pid, toHex('4')])).revert!, /NotWorker/)
  assert.ok((await callReg(alice, 'setWorker', [id, bob, true])).ok)
  const ful = await callReg(bob, 'fulfillPrompt', [pid, toHex('4')])
  assert.ok(ful.ok, ful.revert)
  assert.match((await callReg(bob, 'fulfillPrompt', [pid, toHex('5')])).revert!, /NotPending/)

  const before = await h.balance(bob)
  const w = await callReg(bob, 'withdraw', [])
  assert.ok(w.ok, w.revert)
  assert.equal((await h.balance(bob)) - before, 5_000n)
  assert.match((await callReg(bob, 'withdraw', [])).revert!, /NothingToWithdraw/)

  // cancel path
  const sub2 = await callReg(carol, 'submitPrompt', [id, toHex('hi'), 8, 0, 0], { value: 700n })
  const pid2 = BigInt(h.parse(sub2.logs, REG.abi, 'PromptSubmitted')[0].args.promptId)
  assert.match((await callReg(carol, 'cancelPrompt', [pid2])).revert!, /TooEarly/)
  h.advance(3601)
  assert.match((await callReg(bob, 'cancelPrompt', [pid2])).revert!, /NotRequester/)
  assert.ok((await callReg(carol, 'cancelPrompt', [pid2])).ok)
  assert.ok((await callReg(carol, 'withdraw', [])).ok)
})

test('attestations: bound to the final manifest, one slot per attester, revise, revoke, counts', async () => {
  const id = await newModel(alice, 1)
  const rep = toHex('ran 200 evals, no anomalies found')

  // not Ready yet
  assert.match((await callReg(bob, 'attest', [id, 1, rep])).revert!, /ModelNotReady/)
  h.advance(12)
  assert.ok((await callReg(alice, 'postBlobs', [id, 0, 1n], { blobHashes: [vh(41)] })).ok)

  assert.match((await callReg(bob, 'attest', [id, 0, rep])).revert!, /BadVerdict/)
  assert.match((await callReg(bob, 'attest', [id, 1, '0x'])).revert!, /BadParams/)
  assert.match((await callReg(bob, 'attest', [id, 1, toHex('x'.repeat(4097))])).revert!, /TooLarge/)
  assert.match((await callReg(bob, 'attest', [9999n, 1, rep])).revert!, /UnknownModel/)

  const r = await callReg(bob, 'attest', [id, 1, rep])
  assert.ok(r.ok, r.revert)
  const ev = h.parse(r.logs, REG.abi, 'Attested')[0]
  assert.equal(ev.args.attester.toLowerCase(), bob.toLowerCase())
  assert.equal(ev.args.manifestRoot, rollingRoot([vh(41)])) // refers to exactly these weights
  assert.equal(ev.args.reportHash, keccak256(rep))
  assert.equal(Number(ev.args.revision), 1)

  assert.ok((await callReg(carol, 'attest', [id, 2, toHex('backdoor trigger found: see test 7')])).ok)
  const cnt = async (fn: string) => BigInt((await h.call(alice, reg, enc(fn, [id]), { abi: REG.abi })).ret)
  assert.equal(await cnt('endorseCount'), 1n)
  assert.equal(await cnt('flagCount'), 1n)
  assert.equal(await cnt('attesterCount'), 2n)

  // bob changes his mind: replaces the statement, counts move, still one slot
  assert.ok((await callReg(bob, 'attest', [id, 2, toHex('retested, I now see it too')])).ok)
  assert.equal(await cnt('endorseCount'), 0n)
  assert.equal(await cnt('flagCount'), 2n)
  assert.equal(await cnt('attesterCount'), 2n)

  // revoke
  assert.match((await callReg(alice, 'revokeAttestation', [id])).revert!, /NoAttestation/)
  assert.ok((await callReg(carol, 'revokeAttestation', [id])).ok)
  assert.equal(await cnt('flagCount'), 1n)
  assert.match((await callReg(carol, 'revokeAttestation', [id])).revert!, /NoAttestation/)
  const got: any = await h.call(alice, reg, enc('getAttestation', [id, carol]), { abi: REG.abi })
  assert.ok(got.ok)
})

test('attestations work from a contract account (post-quantum shape) and list pages correctly', async () => {
  const wallet = await h.deploy(bob, (WAL.bytecode + bob.slice(2).padStart(64, '0')) as Hex)
  const viaWallet = (to: Hex, data: Hex) =>
    h.call(bob, wallet, encodeFunctionData({ abi: WAL.abi, functionName: 'execute', args: [to, 0n, data] }), { abi: [...WAL.abi, ...REG.abi] })
  const id = await newModel(alice, 1)
  h.advance(12)
  assert.ok((await callReg(alice, 'postBlobs', [id, 0, 1n], { blobHashes: [vh(51)] })).ok)
  const r = await viaWallet(reg, enc('attest', [id, 1, toHex('audited by a PQ account')]))
  assert.ok(r.ok, r.revert)
  assert.equal(h.parse(r.logs, REG.abi, 'Attested')[0].args.attester.toLowerCase(), wallet.toLowerCase())
  assert.ok((await callReg(carol, 'attest', [id, 1, toHex('second opinion')])).ok)

  const page: any = await h.call(alice, reg, enc('getAttesters', [id, 1, 10]), { abi: REG.abi })
  assert.ok(page.ok)
  assert.ok(page.ret.toLowerCase().includes(carol.slice(2)))
  assert.ok(!page.ret.toLowerCase().includes(wallet.slice(2)))
})
