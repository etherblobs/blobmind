import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { PAYLOAD_PER_BLOB } from './constants.js'
import { payloadLength } from './codec.js'
import type { Hex } from 'viem'

export async function sha256File(path: string): Promise<Hex> {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 4 << 20 })) h.update(chunk as Buffer)
  return `0x${h.digest('hex')}` as Hex
}

/** Reads the payload of blob `index` from the source file (random access, so uploads can resume). */
export async function readPayload(fh: FileHandle, index: number, totalBytes: number | bigint): Promise<Uint8Array> {
  const len = payloadLength(index, totalBytes)
  const buf = Buffer.alloc(len)
  const { bytesRead } = await fh.read(buf, 0, len, index * PAYLOAD_PER_BLOB)
  if (bytesRead !== len) throw new Error(`short read at blob ${index}: ${bytesRead}/${len}`)
  return buf
}

export const openRead = (p: string) => open(p, 'r')
