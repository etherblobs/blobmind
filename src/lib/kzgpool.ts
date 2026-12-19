import os from 'node:os'
import { Worker } from 'node:worker_threads'
import { bytesToHex, commitmentToVersionedHash, type Hex } from 'viem'
import { CELLS_PER_EXT_BLOB } from './constants.js'
import type { PreparedBlob } from './kzg.js'

interface Job {
  id: number
  blobHex: Hex
  resolve: (p: PreparedBlob) => void
  reject: (e: Error) => void
}

const lower = (h: string) => h.toLowerCase() as Hex

/** Default: all cores but one, at most 6 (each worker holds its own copy of the trusted setup, a few hundred MB). */
export const defaultKzgThreads = () => Math.max(1, Math.min(6, os.availableParallelism() - 1))

/**
 * Pool of worker threads that prepare blobs (commitment + 128 cell proofs) in parallel.
 * Results are identical to `prepareBlob`; only the wall-clock time changes.
 */
export class KzgPool {
  private workers: { w: Worker; busy: Job | undefined; ready: boolean }[] = []
  private queue: Job[] = []
  private next = 0
  private closed = false

  constructor(threads = Number(process.env.KZG_THREADS ?? defaultKzgThreads())) {
    const url = new URL('./kzg-worker.mjs', import.meta.url)
    for (let i = 0; i < Math.max(1, threads); i++) {
      const slot = { w: new Worker(url), busy: undefined as Job | undefined, ready: false }
      slot.w.on('message', (m: any) => {
        if (m.ready) {
          slot.ready = true
          return this.pump()
        }
        const job = slot.busy
        slot.busy = undefined
        if (job) {
          if (m.error) job.reject(new Error(`kzg worker: ${m.error}`))
          else if (m.proofs.length !== CELLS_PER_EXT_BLOB) job.reject(new Error(`expected ${CELLS_PER_EXT_BLOB} cell proofs, got ${m.proofs.length}`))
          else {
            const commitment = lower(m.commitment)
            job.resolve({
              blob: job.blobHex,
              commitment,
              cellProofs: (m.proofs as string[]).map(lower),
              versionedHash: commitmentToVersionedHash({ commitment }),
            })
          }
        }
        this.pump()
      })
      slot.w.on('error', (e) => {
        slot.busy?.reject(e instanceof Error ? e : new Error(String(e)))
        slot.busy = undefined
      })
      this.workers.push(slot)
    }
  }

  get size() {
    return this.workers.length
  }

  prepare(blob: Uint8Array): Promise<PreparedBlob> {
    if (this.closed) return Promise.reject(new Error('KzgPool is closed'))
    return new Promise((resolve, reject) => {
      this.queue.push({ id: this.next++, blobHex: bytesToHex(blob), resolve, reject })
      this.pump()
    })
  }

  private pump() {
    for (const slot of this.workers) {
      if (!slot.ready || slot.busy) continue
      const job = this.queue.shift()
      if (!job) return
      slot.busy = job
      slot.w.postMessage({ id: job.id, blobHex: job.blobHex })
    }
  }

  async close() {
    this.closed = true
    await Promise.all(this.workers.map((s) => s.w.terminate()))
  }
}
