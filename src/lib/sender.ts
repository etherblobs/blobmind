import { createWalletClient, http, type Address, type Hex } from 'viem'
import { account as envAccount, chain, need } from './env.js'

/**
 * How a plain (non-blob) contract call leaves the process.
 *
 * Today: EcdsaSender, an ordinary secp256k1 transaction signed with viem.
 *
 * Post-quantum: implement this interface with an EIP-8141 frame transaction
 * (type 0x06) signed with leanSPHINCS. The contract does not change, because
 * it only looks at msg.sender. A SENDER frame whose `target` is the registry and
 * whose `data` is the calldata gives msg.sender = tx.sender (the PQ account).
 * See docs/ARCHITECTURE.md section 7 for the frame layout and the open points
 * of the draft spec. A frame-tx signer is intentionally not shipped here: the spec
 * changed at the 17 Dec 2026 Berlin meeting and there is no stable leanSPHINCS
 * signing library yet.
 */
export interface CallSender {
  readonly address: Address
  send(to: Address, data: Hex, value?: bigint): Promise<Hex>
}

export class EcdsaSender implements CallSender {
  private readonly wallet = createWalletClient({ account: envAccount(), chain: chain(), transport: http(need('RPC_URL'), { timeout: 120_000, retryCount: 5, retryDelay: 1500 }) })
  get address() {
    return this.wallet.account.address
  }
  send(to: Address, data: Hex, value = 0n) {
    return this.wallet.sendTransaction({ to, data, value })
  }
}
