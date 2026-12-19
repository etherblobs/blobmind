import { type Address, type PublicClient } from 'viem'
import { registryAbi } from './registry.js'

export type VerdictName = 'none' | 'endorse' | 'flag'
const NAMES: VerdictName[] = ['none', 'endorse', 'flag']
export const verdictCode = (v: string): 1 | 2 => {
  if (v === 'endorse') return 1
  if (v === 'flag') return 2
  throw new Error(`verdict must be "endorse" or "flag", got "${v}"`)
}

export interface AttestationInfo {
  attester: Address
  verdict: VerdictName
  revision: number
  updatedAt: number
  manifestRoot: `0x${string}`
  reportHash: `0x${string}`
}

/** Reads every attester of a model and their current statement. */
export async function readAttestations(c: PublicClient, registry: Address, modelId: bigint, page = 200): Promise<AttestationInfo[]> {
  const abi = registryAbi()
  const total = Number(await c.readContract({ address: registry, abi, functionName: 'attesterCount', args: [modelId] }))
  const out: AttestationInfo[] = []
  for (let start = 0; start < total; start += page) {
    const who = (await c.readContract({ address: registry, abi, functionName: 'getAttesters', args: [modelId, BigInt(start), BigInt(page)] })) as Address[]
    for (const a of who) {
      const r: any = await c.readContract({ address: registry, abi, functionName: 'getAttestation', args: [modelId, a] })
      out.push({
        attester: a,
        verdict: NAMES[Number(r.verdict)],
        revision: Number(r.revision),
        updatedAt: Number(r.updatedAt),
        manifestRoot: r.manifestRoot,
        reportHash: r.reportHash,
      })
    }
  }
  return out
}

export interface TrustResult {
  ok: boolean
  endorsedBy: Address[]
  flaggedBy: Address[]
  missing: Address[]
  reasons: string[]
}

/**
 * Decides whether a model passes the reader's own trust list.
 * Passes only if (a) none of the trusted attesters currently flags it, and
 * (b) at least `minEndorse` of them endorse it, and (c) each endorsement was made
 * against the model's current manifestRoot (so it is about these exact weights).
 * Attestations from addresses outside `trusted` are ignored: anyone can attest,
 * so the list of whom to believe is the reader's call.
 */
export function evaluateTrust(atts: AttestationInfo[], trusted: Address[], manifestRoot: `0x${string}`, minEndorse = 1): TrustResult {
  const t = new Set(trusted.map((x) => x.toLowerCase()))
  const mine = atts.filter((a) => t.has(a.attester.toLowerCase()) && a.verdict !== 'none')
  const flaggedBy = mine.filter((a) => a.verdict === 'flag').map((a) => a.attester)
  const endorsedBy = mine.filter((a) => a.verdict === 'endorse' && a.manifestRoot === manifestRoot).map((a) => a.attester)
  const seen = new Set(mine.map((a) => a.attester.toLowerCase()))
  const missing = trusted.filter((x) => !seen.has(x.toLowerCase()))
  const reasons: string[] = []
  if (flaggedBy.length) reasons.push(`flagged by ${flaggedBy.join(', ')}`)
  if (endorsedBy.length < minEndorse) reasons.push(`${endorsedBy.length} of ${minEndorse} required endorsements`)
  return { ok: reasons.length === 0, endorsedBy, flaggedBy, missing, reasons }
}
