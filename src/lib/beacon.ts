import { hexToBytes, type Hex } from 'viem'
import { versionedHashOfBlob } from './kzg.js'

export class BeaconError extends Error {
  constructor(message: string, public status?: number) {
    super(message)
    this.name = 'BeaconError'
  }
}

/** Anything that can return blobs of one slot. BeaconClient implements it; tests use an in-memory one. */
export interface BlobSource {
  getBlobs(slot: number, versionedHashes: Hex[]): Promise<Map<Hex, Uint8Array>>
}

export interface BeaconOptions {
  timeoutMs?: number
  retries?: number
  headers?: Record<string, string>
}

/**
 * Minimal Beacon API client for blob retrieval.
 *
 * Endpoint choice. After Fulu/PeerDAS the old `GET /eth/v1/beacon/blob_sidecars/{block_id}`
 * is deprecated; the replacement is `GET /eth/v1/beacon/blobs/{block_id}?versioned_hashes=...`
 * which returns only blob bytes (no commitment/proof). We use the new one first and fall back
 * to the old one when the node answers 404/405/501 for it.
 *
 * Trust. Whatever the node returns is re-hashed locally (KZG commitment -> versioned hash) and
 * matched against the hashes read from the contract, so a lying beacon node cannot inject data.
 */
export class BeaconClient implements BlobSource {
  private readonly base: string
  private readonly timeoutMs: number
  private readonly retries: number
  private readonly headers: Record<string, string>

  constructor(baseUrl: string, opts: BeaconOptions = {}) {
    // fetch() refuses URLs with embedded credentials, so turn them into a Basic auth header.
    const u = new URL(baseUrl)
    const auth: Record<string, string> = {}
    if (u.username) {
      auth.authorization = `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}`
      u.username = ''
      u.password = ''
    }
    this.base = u.toString().replace(/\/+$/, '')
    this.timeoutMs = opts.timeoutMs ?? 20_000
    this.retries = opts.retries ?? 5
    this.headers = { accept: 'application/json', ...auth, ...(opts.headers ?? {}) }
  }

  private async get(path: string): Promise<{ status: number; json?: any }> {
    let lastErr: unknown
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      // A normal (ref'd) timer, not AbortSignal.timeout(): that one is unref'd, so a stalled connection could leave
      // nothing alive in the event loop and Node would quit with "unsettled top-level await". The timer also covers
      // reading the body, not only the response headers.
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(new Error(`timeout after ${this.timeoutMs} ms`)), this.timeoutMs)
      try {
        const res = await fetch(this.base + path, { headers: this.headers, signal: ctl.signal })
        if ([429, 502, 504].includes(res.status) && attempt < this.retries) {
          await res.body?.cancel().catch(() => {})
          clearTimeout(timer)
          await new Promise((r) => setTimeout(r, 500 * 2 ** attempt))
          continue
        }
        if (res.status === 200) return { status: 200, json: await res.json() }
        await res.body?.cancel().catch(() => {})
        return { status: res.status }
      } catch (e) {
        lastErr = e
        if (attempt < this.retries) await new Promise((r) => setTimeout(r, 500 * 2 ** attempt))
      } finally {
        clearTimeout(timer)
      }
    }
    throw new BeaconError(`GET ${path} failed: ${(lastErr as Error)?.message ?? lastErr}`)
  }

  async genesisTime(): Promise<number> {
    const r = await this.get('/eth/v1/beacon/genesis')
    if (r.status !== 200) throw new BeaconError('genesis endpoint failed', r.status)
    return Number(r.json.data.genesis_time)
  }

  /** Seconds per slot; reads SLOT_DURATION_MS (newer specs) or SECONDS_PER_SLOT. */
  async secondsPerSlot(): Promise<number> {
    const r = await this.get('/eth/v1/config/spec')
    if (r.status !== 200) throw new BeaconError('spec endpoint failed', r.status)
    const d = r.json.data
    if (d.SLOT_DURATION_MS) return Number(d.SLOT_DURATION_MS) / 1000
    if (d.SECONDS_PER_SLOT) return Number(d.SECONDS_PER_SLOT)
    throw new BeaconError('spec has neither SLOT_DURATION_MS nor SECONDS_PER_SLOT')
  }

  /** The `slot` must be the beacon slot of the block that included the blob transaction. */
  async getBlobs(slot: number, versionedHashes: Hex[]): Promise<Map<Hex, Uint8Array>> {
    const wanted = new Set(versionedHashes.map((h) => h.toLowerCase() as Hex))
    // No server-side filter: some nodes reject repeated versioned_hashes. We recompute and filter client-side below.
    let blobsHex: Hex[] | undefined
    // A load-balanced public endpoint can answer 404 from a backend that has not got the data yet: retry before giving up.
    const retries404 = Number(process.env.BEACON_404_RETRIES ?? 5)
    let r1 = await this.get(`/eth/v1/beacon/blobs/${slot}`)
    for (let i = 1; r1.status === 404 && i <= retries404; i++) {
      await new Promise((r) => setTimeout(r, 250 * i))
      r1 = await this.get(`/eth/v1/beacon/blobs/${slot}`)
    }
    if (r1.status === 200) {
      blobsHex = r1.json.data as Hex[]
    } else if ([404, 405, 501].includes(r1.status)) {
      // Either the endpoint does not exist (older client) or the slot has no data. Try the legacy endpoint.
      const r2 = await this.get(`/eth/v1/beacon/blob_sidecars/${slot}`)
      if (r2.status === 200) blobsHex = (r2.json.data as { blob: Hex }[]).map((s) => s.blob)
      else if ([400, 404].includes(r2.status)) {
        // 404: slot empty or pruned. 400: the legacy endpoint is disabled on newer nodes.
        console.warn(`\nslot ${slot}: blobs -> HTTP ${r1.status}, blob_sidecars -> HTTP ${r2.status}; treating as unavailable`)
        return new Map()
      } else throw new BeaconError(`blob_sidecars/${slot} -> HTTP ${r2.status}`, r2.status)
    } else if (r1.status === 503) {
      throw new BeaconError(
        `blobs/${slot} -> 503. After Fulu a node can only rebuild blobs if it holds >= 50% of the data columns: run the beacon node as a supernode.`,
        503,
      )
    } else {
      throw new BeaconError(`blobs/${slot} -> HTTP ${r1.status}`, r1.status)
    }

    const out = new Map<Hex, Uint8Array>()
    for (const hex of blobsHex ?? []) {
      const bytes = hexToBytes(hex)
      const vh = await versionedHashOfBlob(bytes) // do not trust the node: recompute
      if (wanted.has(vh)) out.set(vh, bytes)
    }
    return out
  }
}
