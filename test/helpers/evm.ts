import { createBlock } from '@ethereumjs/block'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createEVM, type EVM } from '@ethereumjs/evm'
import { createAccount, createAddressFromString, hexToBytes, bytesToHex } from '@ethereumjs/util'
import { decodeErrorResult, parseEventLogs, type Abi, type Hex } from 'viem'

/** Tiny in-process EVM (Prague rules, so BLOBHASH exists) used to exercise the contracts. */
export class Harness {
  evm!: EVM
  common = new Common({ chain: Mainnet, hardfork: Hardfork.Prague })
  number = 100n
  timestamp: bigint
  constructor(startTimestamp = 1_797_247_200n + 12n * 1000n) {
    this.timestamp = startTimestamp
  }
  static async create(ts?: bigint) {
    const h = new Harness(ts)
    h.evm = await createEVM({ common: h.common })
    return h
  }
  async fund(addr: Hex, wei: bigint) {
    await this.evm.stateManager.putAccount(createAddressFromString(addr), createAccount({ balance: wei }))
  }
  async balance(addr: Hex) {
    return (await this.evm.stateManager.getAccount(createAddressFromString(addr)))?.balance ?? 0n
  }
  advance(seconds: number) {
    this.timestamp += BigInt(seconds)
    this.number += 1n
  }
  async deploy(caller: Hex, initcode: Hex) {
    const r = await this.evm.runCall({
      caller: createAddressFromString(caller),
      data: hexToBytes(initcode),
      gasLimit: 30_000_000n,
      block: this.block(),
    })
    if (r.execResult.exceptionError) throw new Error(`deploy failed: ${r.execResult.exceptionError.error}`)
    return bytesToHex(r.createdAddress!.bytes) as Hex
  }
  private block() {
    return createBlock({ header: { number: this.number, timestamp: this.timestamp, gasLimit: 60_000_000n } }, { common: this.common })
  }
  async call(
    caller: Hex,
    to: Hex,
    data: Hex,
    o: { value?: bigint; blobHashes?: Hex[]; abi?: Abi } = {},
  ) {
    const r = await this.evm.runCall({
      caller: createAddressFromString(caller),
      origin: createAddressFromString(caller),
      to: createAddressFromString(to),
      data: hexToBytes(data),
      value: o.value ?? 0n,
      gasLimit: 16_000_000n,
      block: this.block(),
      blobVersionedHashes: o.blobHashes as any,
    })
    const err = r.execResult.exceptionError
    const ret = bytesToHex(r.execResult.returnValue) as Hex
    let revert: string | undefined
    if (err) {
      revert = err.error
      if (o.abi && ret !== '0x') {
        try {
          const d = decodeErrorResult({ abi: o.abi, data: ret })
          revert = `${d.errorName}(${(d.args ?? []).join(',')})`
        } catch {}
      }
    }
    const logs = r.execResult.logs ?? []
    return {
      ok: !err,
      revert,
      ret,
      gas: r.execResult.executionGasUsed,
      logs: logs.map(([a, t, d]) => ({ address: bytesToHex(a) as Hex, topics: t.map((x) => bytesToHex(x)) as [Hex, ...Hex[]], data: bytesToHex(d) as Hex })),
    }
  }
  parse(logs: ReturnType<Harness['call']> extends Promise<infer R> ? (R extends { logs: infer L } ? L : never) : never, abi: Abi, eventName: string) {
    return parseEventLogs({ abi, logs: logs as any, eventName }) as any[]
  }
}
