import { loadKZG } from 'kzg-wasm'
import { bytesToHex, hexToBytes, commitmentToVersionedHash, type Hex } from 'viem'
import { CELLS_PER_EXT_BLOB } from './constants.js'

type Kzg = Awaited<ReturnType<typeof loadKZG>>
let cached: Promise<Kzg> | undefined

/** Loads the trusted setup once (about 10 s the first time, WASM). */
export const getKzg = (): Promise<Kzg> => (cached ??= loadKZG())

const lower = (h: string) => h.toLowerCase() as Hex

export interface PreparedBlob {
  blob: Hex
  commitment: Hex
  /** 128 cell proofs (EIP-7594). Mandatory since Osaka: v0 single-proof sidecars are rejected. */
  cellProofs: Hex[]
  versionedHash: Hex
}

/** About 0.5 s per blob on one core (cell proofs dominate). */
export async function prepareBlob(blob: Uint8Array): Promise<PreparedBlob> {
  const kzg = await getKzg()
  const blobHex = bytesToHex(blob)
  const commitment = lower(kzg.blobToKZGCommitment(blobHex))
  const { proofs } = kzg.computeCellsAndKZGProofs(blobHex)
  if (proofs.length !== CELLS_PER_EXT_BLOB) throw new Error(`expected ${CELLS_PER_EXT_BLOB} cell proofs, got ${proofs.length}`)
  return {
    blob: blobHex,
    commitment,
    cellProofs: proofs.map(lower),
    versionedHash: commitmentToVersionedHash({ commitment }),
  }
}

/** Recompute the versioned hash of retrieved blob bytes. Makes the beacon node untrusted. */
export async function versionedHashOfBlob(blob: Uint8Array | Hex): Promise<Hex> {
  const kzg = await getKzg()
  const hex = typeof blob === 'string' ? blob : bytesToHex(blob)
  return commitmentToVersionedHash({ commitment: lower(kzg.blobToKZGCommitment(hex)) })
}

export { hexToBytes }
