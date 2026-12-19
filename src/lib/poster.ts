import { encodeFunctionData, parseEventLogs, type Address, type Hex, type LocalAccount, type PublicClient } from 'viem'
import { buildBlobTx } from './blobtx.js'
import type { PreparedBlob } from './kzg.js'
import { registryAbi } from './registry.js'

export interface PosterConfig {
  pub: PublicClient
  account: LocalAccount
  registry: Address
  chainId: number
  /** Gas headroom. Measured on hegota-devnet-0: ~231k gas per appended blob. Limit is set well above that; unused gas is refunded. */
  gasPerBlob?: bigint
  baseGas?: bigint
  priorityFee?: bigint
}

export interface Posted {
  txHash: Hex
  blockNumber: bigint
  slot: number
  indices: number[]
  gasUsed: bigint
  effectiveGasPrice: bigint
}

/** Sends `postBlobs` as an EIP-4844 transaction (EIP-7594 wrapper) addressed to the registry. */
export class BlobPoster {
  constructor(private cfg: PosterConfig) {}

  pendingNonce() {
    return this.cfg.pub.getTransactionCount({ address: this.cfg.account.address, blockTag: 'pending' })
  }

  async fees() {
    const { pub } = this.cfg
    const [block, blobBase] = await Promise.all([pub.getBlock(), pub.getBlobBaseFee()])
    const tip = this.cfg.priorityFee ?? BigInt(process.env.PRIORITY_FEE_WEI ?? 1_000_000_000)
    return {
      maxPriorityFeePerGas: tip,
      maxFeePerGas: (block.baseFeePerGas ?? 1_000_000_000n) * 2n + tip,
      // The blob fee can rise ~8% per block while we are above target; x3 survives a pipeline of several blocks.
      maxFeePerBlobGas: blobBase * 3n + 1n,
    }
  }

  async send(modelId: bigint, startIndex: number, blobs: PreparedBlob[], nonce: number, fees?: Awaited<ReturnType<BlobPoster['fees']>>): Promise<Hex> {
    const f = fees ?? (await this.fees())
    const data = encodeFunctionData({ abi: registryAbi(), functionName: 'postBlobs', args: [modelId, startIndex, BigInt(blobs.length)] })
    const baseGas = this.cfg.baseGas ?? BigInt(process.env.BASE_GAS ?? 120_000)
    const perBlob = this.cfg.gasPerBlob ?? BigInt(process.env.GAS_PER_BLOB ?? 400_000)
    const gas = baseGas + perBlob * BigInt(blobs.length)
    const { raw } = await buildBlobTx(this.cfg.account, {
      chainId: this.cfg.chainId,
      nonce,
      to: this.cfg.registry,
      data,
      gas,
      ...f,
      blobs,
    })
    return this.cfg.pub.request({ method: 'eth_sendRawTransaction', params: [raw] }) as Promise<Hex>
  }

  async confirm(txHash: Hex, timeoutMs = 10 * 60_000): Promise<Posted> {
    const rc = await this.cfg.pub.waitForTransactionReceipt({ hash: txHash, timeout: timeoutMs })
    if (rc.status !== 'success') {
      const tx = await this.cfg.pub.getTransaction({ hash: txHash })
      if (rc.gasUsed >= (tx.gas * 98n) / 100n)
        throw new Error(`postBlobs ran out of gas in block ${rc.blockNumber} (tx ${txHash}, limit ${tx.gas}). Raise GAS_PER_BLOB and resume with --model-id.`)
      throw new Error(`postBlobs reverted in block ${rc.blockNumber} (tx ${txHash}); run: npm run diagnose -- ${txHash}`)
    }
    const logs = parseEventLogs({ abi: registryAbi(), logs: rc.logs, eventName: 'BlobPosted' }) as any[]
    if (!logs.length) throw new Error(`no BlobPosted events in ${txHash}`)
    return { txHash, blockNumber: rc.blockNumber, slot: Number(logs[0].args.slot), indices: logs.map((l) => Number(l.args.index)), gasUsed: rc.gasUsed, effectiveGasPrice: rc.effectiveGasPrice }
  }
}
