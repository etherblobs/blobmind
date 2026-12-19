import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { encodeBlob } from '../src/lib/codec.js'
import { PAYLOAD_PER_BLOB } from '../src/lib/constants.js'
import { prepareBlob } from '../src/lib/kzg.js'
import { KzgPool } from '../src/lib/kzgpool.js'

test('worker pool returns exactly what single-threaded prepareBlob returns, in the order requested', async () => {
  const pool = new KzgPool(2)
  try {
    const blobs = [0, 1, 2].map(() => encodeBlob(randomBytes(PAYLOAD_PER_BLOB)))
    const viaPool = await Promise.all(blobs.map((b) => pool.prepare(b)))
    for (let i = 0; i < blobs.length; i++) {
      const direct = await prepareBlob(blobs[i])
      assert.deepEqual(viaPool[i], direct)
    }
  } finally {
    await pool.close()
  }
})
