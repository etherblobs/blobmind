import { open } from 'node:fs/promises'
import type { Hex } from 'viem'
import type { BlobSource } from './beacon.js'
import { decodeBlob, payloadLength } from './codec.js'
import { PAYLOAD_PER_BLOB, RETENTION_SLOTS } from './constants.js'
import { sha256File } from './fileio.js'
import { rollingRoot, type BlobRefInfo, type ModelInfo } from './registry.js'

export class BlobsMissingError extends Error {
  constructor(public missing: BlobRefInfo[], public currentSlot?: number) {
    super(
      `${missing.length} blob(s) not available from the beacon node (indices ${missing
        .slice(0, 10)
        .map((m) => m.index)
        .join(', ')}${missing.length > 10 ? ', ...' : ''}). They were probably pruned: ` +
        `CL retention is ${RETENTION_SLOTS} slots. Restore them from an archive node, or re-post with keepalive.`,
    )
    this.name = 'BlobsMissingError'
  }
}

export interface AssembleOptions {
  model: ModelInfo
  refs: BlobRefInfo[]
  source: BlobSource
  outPath: string
  concurrency?: number
  currentSlot?: number
  onProgress?: (done: number, total: number) => void
}

/**
 * Rebuild the .gguf from blobs. Verifies, in order:
 *   1. the refs list is complete and matches the contract's rolling manifestRoot;
 *   2. every blob's recomputed versioned hash equals the on-chain one (done inside BlobSource);
 *   3. the final file's sha-256 equals the on-chain fileSha256.
 */
export async function assembleModel(o: AssembleOptions): Promise<void> {
  const { model, refs, source } = o
  if (model.status !== 2) throw new Error('model is not Ready (upload incomplete)')
  if (refs.length !== model.blobCount) throw new Error(`manifest has ${refs.length} refs, expected ${model.blobCount}`)
  if (rollingRoot(refs.map((r) => r.versionedHash)) !== model.manifestRoot) throw new Error('manifestRoot mismatch: RPC returned an inconsistent manifest')

  // group by slot: one beacon request per slot
  const bySlot = new Map<number, BlobRefInfo[]>()
  for (const r of refs) bySlot.set(r.slot, [...(bySlot.get(r.slot) ?? []), r])
  const groups = [...bySlot.entries()]

  const fh = await open(o.outPath, 'w')
  const missing: BlobRefInfo[] = []
  let done = 0
  try {
    await fh.truncate(Number(model.totalBytes))
    let next = 0
    const worker = async () => {
      while (next < groups.length) {
        const [slot, rs] = groups[next++]
        const got = await source.getBlobs(slot, [...new Set(rs.map((r) => r.versionedHash))])
        for (const r of rs) {
          const blob = got.get(r.versionedHash.toLowerCase() as Hex)
          if (!blob) {
            missing.push(r)
            continue
          }
          const payload = decodeBlob(blob).subarray(0, payloadLength(r.index, model.totalBytes))
          await fh.write(payload, 0, payload.length, r.index * PAYLOAD_PER_BLOB)
          o.onProgress?.(++done, refs.length)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(o.concurrency ?? 6, groups.length) }, worker))
  } finally {
    await fh.close()
  }
  if (missing.length) throw new BlobsMissingError(missing.sort((a, b) => a.index - b.index), o.currentSlot)

  const sha = await sha256File(o.outPath)
  if (sha !== model.fileSha256) throw new Error(`sha256 mismatch: got ${sha}, on-chain ${model.fileSha256}`)
}
