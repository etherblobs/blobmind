import { BYTES_PER_BLOB, FIELD_ELEMENTS_PER_BLOB, PAYLOAD_PER_BLOB } from './constants.js'

/**
 * Pack up to PAYLOAD_PER_BLOB bytes into one 131_072-byte blob.
 * Layout per field element: [0x00][31 payload bytes]. A leading 0x00 keeps the
 * 256-bit value below the BLS12-381 modulus (0x73ed...), which blobs require.
 * Each blob is self-contained, so any single blob can be re-posted on its own.
 */
export function encodeBlob(payload: Uint8Array): Uint8Array {
  if (payload.length > PAYLOAD_PER_BLOB) throw new Error(`payload ${payload.length} > ${PAYLOAD_PER_BLOB}`)
  const blob = new Uint8Array(BYTES_PER_BLOB)
  for (let i = 0; i < FIELD_ELEMENTS_PER_BLOB; i++) {
    const src = i * 31
    if (src >= payload.length) break
    blob.set(payload.subarray(src, Math.min(src + 31, payload.length)), i * 32 + 1)
  }
  return blob
}

/** Inverse of encodeBlob. Always returns PAYLOAD_PER_BLOB bytes; the caller trims the last blob. */
export function decodeBlob(blob: Uint8Array): Uint8Array {
  if (blob.length !== BYTES_PER_BLOB) throw new Error(`blob must be ${BYTES_PER_BLOB} bytes, got ${blob.length}`)
  const out = new Uint8Array(PAYLOAD_PER_BLOB)
  for (let i = 0; i < FIELD_ELEMENTS_PER_BLOB; i++) {
    if (blob[i * 32] !== 0) throw new Error(`field element ${i} has a non-zero high byte: not a blob from this codec`)
    out.set(blob.subarray(i * 32 + 1, i * 32 + 32), i * 31)
  }
  return out
}

export const blobCountFor = (totalBytes: number | bigint): number =>
  Number((BigInt(totalBytes) + BigInt(PAYLOAD_PER_BLOB) - 1n) / BigInt(PAYLOAD_PER_BLOB))

/** Number of payload bytes held by blob `index` of a file of `totalBytes`. */
export function payloadLength(index: number, totalBytes: number | bigint): number {
  const total = BigInt(totalBytes)
  const start = BigInt(index) * BigInt(PAYLOAD_PER_BLOB)
  if (start >= total) return 0
  const rest = total - start
  return Number(rest < BigInt(PAYLOAD_PER_BLOB) ? rest : BigInt(PAYLOAD_PER_BLOB))
}
