/** Protocol constants. Sources: EIP-4844, EIP-7594 (PeerDAS), EIP-7892 (BPO), hegota-devnet-0 genesis/config. */
export const BYTES_PER_FIELD_ELEMENT = 32
export const FIELD_ELEMENTS_PER_BLOB = 4096
export const BYTES_PER_BLOB = BYTES_PER_FIELD_ELEMENT * FIELD_ELEMENTS_PER_BLOB // 131_072
export const CELLS_PER_EXT_BLOB = 128

/**
 * Codec 1: 31 payload bytes per field element, high byte forced to 0x00 so the
 * element is always < BLS12-381 scalar modulus. 96.9% efficient.
 * (A 4-elements-per-127-bytes packing reaches 99.2% but is not implemented here.)
 */
export const CODEC_FE31 = 1
export const PAYLOAD_PER_BLOB = FIELD_ELEMENTS_PER_BLOB * 31 // 126_976

/** Osaka/Fusaka: max blobs in one transaction. */
export const MAX_BLOBS_PER_TX = 6

/** hegota-devnet-0 blob schedule (genesis.json: bpo2 target 14 / max 21). */
export const DEVNET_TARGET_BLOBS_PER_BLOCK = 14
export const DEVNET_MAX_BLOBS_PER_BLOCK = 21

export const SLOTS_PER_EPOCH = 32
/** MIN_EPOCHS_FOR_BLOB_SIDECARS_REQUESTS (== ..._DATA_COLUMN_SIDECARS_REQUESTS) in the devnet CL config. */
export const RETENTION_EPOCHS = 4096
export const RETENTION_SLOTS = RETENTION_EPOCHS * SLOTS_PER_EPOCH // 131_072

/** hegota-devnet-0 */
export const HEGOTA_DEVNET_0 = {
  chainId: 705632405,
  /** bogotaTime(1797254880) - HEZE_FORK_EPOCH(20) * 32 * 12 = 1797247200 = 2026-12-14 11:20:00 UTC. Verify via /eth/v1/beacon/genesis. */
  genesisTimeDerived: 1797247200,
  secondsPerSlot: 12,
} as const
