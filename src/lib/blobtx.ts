import {
  fromRlp,
  toRlp,
  serializeTransaction,
  keccak256,
  parseSignature,
  type Address,
  type Hex,
  type LocalAccount,
} from 'viem'
import type { PreparedBlob } from './kzg.js'

export interface BlobTxParams {
  chainId: number
  nonce: number
  to: Address
  data: Hex
  gas: bigint
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
  maxFeePerBlobGas: bigint
  blobs: PreparedBlob[]
}

/**
 * Build a signed type-0x03 transaction with the EIP-7594 network wrapper
 * (wrapper_version = 1, cell proofs), which is what Osaka-and-later nodes accept:
 *
 *   0x03 || rlp([ tx_payload_body, 0x01, blobs, commitments, cell_proofs ])
 *
 * viem 2.x only knows the v0 wrapper (one proof per blob), so the signed payload
 * is produced with viem and the wrapper is assembled here.
 * The blobs travel in the wrapper only; the block carries just the versioned hashes.
 */
export async function buildBlobTx(account: LocalAccount, p: BlobTxParams): Promise<{ raw: Hex; txHash: Hex }> {
  if (p.blobs.length < 1 || p.blobs.length > 6) throw new Error('1..6 blobs per transaction')
  const base = {
    type: 'eip4844' as const,
    chainId: p.chainId,
    nonce: p.nonce,
    to: p.to,
    data: p.data,
    value: 0n,
    gas: p.gas,
    maxFeePerGas: p.maxFeePerGas,
    maxPriorityFeePerGas: p.maxPriorityFeePerGas,
    maxFeePerBlobGas: p.maxFeePerBlobGas,
    blobVersionedHashes: p.blobs.map((b) => b.versionedHash),
    accessList: [],
  }
  const unsigned = serializeTransaction(base)
  const sig = parseSignature(await account.sign!({ hash: keccak256(unsigned) }))
  const signed = serializeTransaction(base, sig) // 0x03 || rlp(payload), no sidecar
  if (!signed.startsWith('0x03')) throw new Error('unexpected tx type prefix')
  const payload = fromRlp(`0x${signed.slice(4)}` as Hex) // nested array of hex strings
  const wrapped = toRlp([
    payload,
    '0x01',
    p.blobs.map((b) => b.blob),
    p.blobs.map((b) => b.commitment),
    p.blobs.flatMap((b) => b.cellProofs),
  ] as any)
  return { raw: `0x03${wrapped.slice(2)}` as Hex, txHash: keccak256(signed) }
}
