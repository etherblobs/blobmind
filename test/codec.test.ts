import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { decodeBlob, encodeBlob, blobCountFor, payloadLength } from '../src/lib/codec.js'
import { PAYLOAD_PER_BLOB, BYTES_PER_BLOB } from '../src/lib/constants.js'

// BLS12-381 scalar field modulus
const BLS_MODULUS = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n

test('roundtrip at boundaries', () => {
  for (const n of [0, 1, 30, 31, 32, 4096 * 31 - 1, PAYLOAD_PER_BLOB]) {
    const p = randomBytes(n)
    const blob = encodeBlob(p)
    assert.equal(blob.length, BYTES_PER_BLOB)
    assert.deepEqual(Buffer.from(decodeBlob(blob).subarray(0, n)), p)
  }
})

test('every field element is below the BLS modulus, even for all-0xff payloads', () => {
  const blob = encodeBlob(new Uint8Array(PAYLOAD_PER_BLOB).fill(0xff))
  for (let i = 0; i < 4096; i++) {
    const fe = BigInt('0x' + Buffer.from(blob.subarray(i * 32, i * 32 + 32)).toString('hex'))
    assert.ok(fe < BLS_MODULUS)
  }
})

test('rejects foreign blobs and oversize payloads', () => {
  const bad = new Uint8Array(BYTES_PER_BLOB)
  bad[64] = 1
  assert.throws(() => decodeBlob(bad))
  assert.throws(() => encodeBlob(new Uint8Array(PAYLOAD_PER_BLOB + 1)))
})

test('blob count and per-blob lengths add up', () => {
  for (const total of [1, PAYLOAD_PER_BLOB, PAYLOAD_PER_BLOB + 1, 5 * PAYLOAD_PER_BLOB + 7, 1_000_000_000]) {
    const n = blobCountFor(total)
    let sum = 0
    for (let i = 0; i < n; i++) sum += payloadLength(i, total)
    assert.equal(sum, total)
    assert.equal(payloadLength(n, total), 0)
  }
})
