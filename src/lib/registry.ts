import { readFileSync } from 'node:fs'
import { type Abi, type Address, type Hex, type PublicClient } from 'viem'
import { keccak256, encodePacked } from 'viem'

function artifact(name: string): { abi: Abi; bytecode: Hex } {
  const p = new URL(`../../artifacts/${name}.json`, import.meta.url)
  return JSON.parse(readFileSync(p, 'utf8'))
}
export const registryArtifact = () => artifact('BlobModelRegistry')
export const registryAbi = (): Abi => registryArtifact().abi

export interface ModelInfo {
  owner: Address
  status: number // 0 none, 1 uploading, 2 ready
  codec: number
  blobCount: number
  blobsRegistered: number
  bytesPerBlob: number
  totalBytes: bigint
  fileSha256: Hex
  manifestRoot: Hex
  name: string
}
export interface BlobRefInfo {
  index: number
  versionedHash: Hex
  slot: number
  blockNumber: number
  generation: number
}

export async function readModel(c: PublicClient, registry: Address, modelId: bigint): Promise<ModelInfo> {
  const m: any = await c.readContract({ address: registry, abi: registryAbi(), functionName: 'getModel', args: [modelId] })
  return {
    owner: m.owner,
    status: Number(m.status),
    codec: Number(m.codec),
    blobCount: Number(m.blobCount),
    blobsRegistered: Number(m.blobsRegistered),
    bytesPerBlob: Number(m.bytesPerBlob),
    totalBytes: m.totalBytes,
    fileSha256: m.fileSha256,
    manifestRoot: m.manifestRoot,
    name: m.name,
  }
}

/** Reads the whole manifest in pages. */
export async function readRefs(c: PublicClient, registry: Address, modelId: bigint, total: number, page = 300): Promise<BlobRefInfo[]> {
  const out: BlobRefInfo[] = []
  for (let start = 0; start < total; start += page) {
    const part: any[] = (await c.readContract({
      address: registry,
      abi: registryAbi(),
      functionName: 'getBlobRefs',
      args: [modelId, start, Math.min(page, total - start)],
    })) as any
    part.forEach((r, i) =>
      out.push({ index: start + i, versionedHash: r.versionedHash, slot: Number(r.slot), blockNumber: Number(r.blockNumber), generation: Number(r.generation) }),
    )
  }
  return out
}

/** Same rolling hash as the contract: root_i = keccak256(root_{i-1} ++ versionedHash_i), root_{-1} = 0. */
export function rollingRoot(hashes: Hex[]): Hex {
  let root: Hex = `0x${'00'.repeat(32)}`
  for (const h of hashes) root = keccak256(encodePacked(['bytes32', 'bytes32'], [root, h]))
  return root
}
