# Blobmind architecture: storing and serving a model on public chains

Status: prototype. Research date 2026-12-19, updated 2026-12-20. Everything marked **verified locally** was run in this repo's test suite. Everything marked **unverified on devnet** has not been run against a live network (the build sandbox cannot reach the chains, so live results come from runs on the maintainer's own computer). Run `npm run probe` first.

Blobmind is not tied to one chain. Part 1 describes the design that is the same everywhere. Parts 2 to 4 describe each network we tested: Ethereum (Hegotá devnet-0), BNB New L1 devnet and Solana Edgenet.

# Part 1. The design on one page

A model is one file (a `.gguf`). The same steps apply on every chain:

1. **Cut** the file into pieces that fit what the chain accepts in one transaction.
2. **Store** the pieces on the chain, in whatever place that chain keeps data.
3. **Anchor** the whole file with its sha-256, so anyone can tell if a rebuilt file is the right one.
4. **Rebuild** by reading the pieces back, putting them in order and hashing the result. The node you read from is never trusted: only the final hash decides.
5. **Run** the file off-chain. No chain can run the model; the chain proves which weights, not that an answer is right.

Same bytes give the same hash anywhere, so a file can be posted again on the next test network, or on another chain, and checked against the same fingerprint (for the 0.8B model: sha-256 `bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517`).

What differs per chain is **where the bytes live and how long they stay**:

| | Ethereum (Hegotá devnet-0) | BNB New L1 devnet | Solana Edgenet |
|---|---|---|---|
| Where the bytes live | blobs in the consensus layer | transaction calldata | data of accounts owned by the loader program |
| Unit per transaction | up to 6 blobs of 126,976 B | up to about 126 KB | 1,200 B per write |
| How long they stay | about 18.2 days, then pruned (keeper re-posts) | as long as the chain keeps history | as long as the account exists and its rent stays locked |
| Integrity anchor | `BlobModelRegistry` contract with rolling `manifestRoot` | hash printed by the test script | `manifest.json` written by the uploader (no registry program yet) |
| Post-quantum signing tested | no (needs EIP-8141) | no | yes, every transaction ML-DSA-44 |
| What we proved | whole 0.8B model, rebuilt and hash-matched | calldata stored and read back | 1 MiB stored, read back, hash-matched; whole 0.8B stored in 533 accounts, rebuilt and hash-matched |
| Test network lifetime | replaced by the next devnet | devnet | reset about a week after 17 Dec 2026 |

Two consequences drive the design:

1. **Blob chains and the EVM:** `BLOBHASH` returns only the 32-byte versioned hash, so a contract cannot read blob bytes. Weights are fetched off-chain through the Beacon API. The chain is the integrity anchor and availability ledger, not the compute.
2. **Nothing on a test network is permanent.** Blobs expire, devnets are replaced and Edgenet resets. Keep the `.gguf` elsewhere; posting it again takes the same bytes.

**Check it on an explorer:** [Hegotá registry contract](https://dora.hegota-devnet-0.ethpandaops.io/search?q=0xd34a521163e68e3d55347046c21588775c7d47ea) (Dora, a beacon explorer that does not verify Solidity source) · [BNB New L1 devnet, newL1Trace](https://3c88a668d99f13eb2b89.com/address/0x1407229355dC0BC1852d2CDD9f39154537716Ef2) · [Solana Edgenet test wallet](https://explorer.solana.com/address/9eLP5RC4Pe1ZLT1oX5yKC3RbBxfBarch2ezCMomrD7ap?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com) (Solana Explorer, custom cluster `https://edgenet.solana.com`).


# Part 2. Ethereum: Hegotá devnet-0

### 2.1 Layers and lifetimes

| Layer | What it holds | Lifetime |
|---|---|---|
| Execution layer (EL) state | model manifest: versioned hashes, slots, file sha-256, prompt queue, result hashes | permanent |
| EL block history / events | prompts and results (as logs) | permanent (as long as the chain exists) |
| **Consensus layer blob store** | the actual weight bytes | **4096 epochs = 131,072 slots = 18.2 days**, then pruned |

Permanence of the bytes is bought by re-posting the same bytes before expiry (section 2.5). Without a keeper the model is gone after about 18 days, unless some node operator chooses to archive.

### 2.2 Network facts used (sources in Part 6)

- hegota-devnet-0: chain id **705632405**, launched 2026-12-14 11:20 UTC with 4,200 validators; Hegota rules from CL epoch 20 (EL `bogotaTime` 1797254880). Both Gloas (ePBS) and Fulu are active from epoch 0.
- Derived beacon genesis time: `1797254880 - 20*32*12 = 1797247200` (= 2026-12-14 11:20:00 UTC, matches the announcement). `deploy.ts` reads it from `/eth/v1/beacon/genesis` instead of trusting this number.
- Blob schedule (genesis.json, fork `bpo2`, no Hegota-specific entry): **target 14, max 21 blobs per block**, update fraction 11,684,671. CL config: `BLOB_SCHEDULE` epoch 0 -> max 21.
- Per transaction: **max 6 blobs** (Osaka). Osaka introduced the **EIP-7594 network wrapper with 128 cell proofs per blob**, and transaction pools expect it after the fork. This prototype always sends that form (the older single-proof wrapper is not used).
- Retention: `MIN_EPOCHS_FOR_BLOB_SIDECARS_REQUESTS = MIN_EPOCHS_FOR_DATA_COLUMN_SIDECARS_REQUESTS = 4096`; slot = 12 s; `CUSTODY_REQUIREMENT = 4` of 128 columns (an ordinary non-validating node custodies only that minimum).
- In scope on the devnet: EIP-8141 (frame tx, unaggregated leanSPHINCS), EIP-7851 (code-controlled EOA delegation), EIP-8151 (restricted `ecRecover`), EIP-8483 (PQ key registration).

### 2.3 Data format

- File is cut into fixed payloads of **126,976 bytes** (4096 field elements x 31 bytes). Each 32-byte field element is `0x00 || 31 data bytes`, so it is always below the BLS12-381 modulus. 96.9% efficiency. A 127-bytes-per-4-elements packing (99.2%) would save about 2.4% blobs; not implemented.
- Every blob is **self-contained** (index i holds bytes `[i*126976, ...)`; only the last is short). Same bytes -> same commitment -> same versioned hash. That is what makes re-posting verifiable on-chain.
- The contract stores the declared size, `fileSha256`, `codec`, `bytesPerBlob`, and a rolling `manifestRoot = keccak(root || versionedHash_i)` in index order.

#### Capacity (`npm run plan`; 1 gwei base fee, 1 gwei tip, nobody else posting blobs)

| File | Blobs | Txs (6 each) | 12 blobs/block | 18 blobs/block | 21 blobs/block |
|---|---|---|---|---|---|
| 300 MB | 2,363 | 394 | 197 blocks, 39 min | 132 blocks, 26 min | 113 blocks, 23 min |
| 500 MB | 3,938 | 657 | 329 blocks, 66 min | 219 blocks, 44 min | 188 blocks, 38 min |
| 1 GB (1e9 B) | 7,876 | 1,313 | 657 blocks, 131 min | 438 blocks, 88 min | 376 blocks, 75 min, **fee explodes** |
| 1 GiB | 8,457 | 1,410 | 705 blocks, 141 min | 470 blocks, 94 min | 403 blocks, 81 min, **fee explodes** |

- Block count = ceil(blobs / blobs-per-block); 12 s per block. Three full transactions give 18 blobs per block; reaching 21 needs a fourth, 3-blob transaction.
- **Stay at or below the target (14) unless you accept exponential blob fees.** Above target the excess accumulates every block. Sustained 21/block for 1 GB ends at a blob base fee of about 6e12 wei (6,100 gwei); 18/block ends near 0.3 gwei; 12/block stays at the floor. This is why `upload.ts` defaults to `--blobs-per-block 12`.
- Blob cost at the floor is small (EIP-7918 reserve floor is about baseFee/16 per blob gas: 0.065 ETH for 1 GB). **Execution cost dominates and is almost all tip**: about 55k gas per blob (measured), so 0.93 ETH for 1 GB at a 1 gwei tip. Lower `PRIORITY_FEE_WEI` on a devnet.
- Uploader CPU: about 0.5 s per blob for cell proofs (`kzg-wasm`, one core): 1 GB = about 66 min of proving, similar to the chain-limited time, so the upload script overlaps proving of the next group with confirmation of the previous.
- Other users' blobs share the same 21-slot block budget; the table assumes an idle devnet.

### 2.4 Upload flow

```
 model.gguf --split--> blob_0 .. blob_{N-1}            (126,976 B payload each, self-contained)
                              |  KZG commitment + 128 cell proofs  (kzg-wasm)
                              v
 tx_k : type 0x03, to = Registry, data = postBlobs(modelId, startIndex, count<=6)
        wrapper v1: rlp([payload, 0x01, blobs, commitments, cell_proofs])
                              |
        EL: BlobModelRegistry.postBlobs
              for i in 0..count-1:  h = BLOBHASH(i)            <- cannot be forged by the caller
                                    slot = (block.timestamp - GENESIS_TIME) / 12   <- derived, not asserted
                                    append (idx == registered) or refresh (idx < registered, hash must match)
```

- `createModel(name, totalBytes, fileSha256, blobCount)` first; `blobCount` must equal `ceil(totalBytes / 126976)`.
- The blob transaction is **addressed to the registry**, so hashing, slot and ordering are enforced in one atomic step. There is no separate "register" transaction that could disagree with what was actually posted.
- Ordering: appends must be index-contiguous. Several transactions from the same account in one block are included in nonce order, so `startIndex` stays contiguous. A gap reverts (`GapInUpload`). Uploads resume from `blobsRegistered` (`--model-id`).
- The transaction must carry exactly `count` blobs (`ExtraBlob` / `MissingBlob` otherwise), so no blob is paid for without being recorded.
- When the last blob is registered the model becomes `Ready` and emits `ModelReady(manifestRoot)`.
- viem 2.58 only knows the v0 (single proof) wrapper, so `src/lib/blobtx.ts` signs with viem and assembles the v1 wrapper itself. **Verified locally** by parsing the result with `@ethereumjs/tx` (independent implementation): wrapper version, commitment -> hash, cell-proof batch verification, sender recovery.
- Clients typically cap pending blob transactions per account, so keep the pipeline shallow (the script confirms each block's batch before sending the next).

### 2.5 Beating blob pruning

| Mechanism | What it does | Cost / caveat |
|---|---|---|
| **Keepalive re-post** (`keepalive.ts`) | every ~12 days re-send blobs whose newest slot is older than `--max-age-days`; the contract sees the same hash, bumps `generation`, stores the new slot | one full upload's cost per cycle (same bytes, so same ETH). Needs the bytes: fetched from the beacon node while still inside the window, so keepalive must never run later than day 18. |
| **Archive node / supernode** | an operator keeps columns/blobs beyond 4096 epochs | client-specific retention options (check your client's docs for keeping blobs/data columns past the default window; I did not verify the flag names for the devnet client builds). Not enforceable from a contract. |
| **Local cache** | the worker keeps the assembled `.gguf`; the sha-256 on-chain proves it is the right one | off-chain, but it means pruning only hurts new workers. |
| On-chain view | `expiresAtSlot(modelId, i)`, `isRetrievable(modelId, i)` | lets any client or keeper decide when to act |

Design notes:
- Refresh needs no trust: `postBlobs` on an existing index reverts with `HashMismatch` unless the bytes (hence commitment) are identical.
- `manifestRoot` never changes on refresh, so cached manifests stay valid; only `slot` moves, and readers always use the newest slot.
- The 12-day default leaves 6 days of slack against the 18.2-day window. Choose a smaller number if your keeper may be offline.
- Not implemented, possible extension: a proof-of-retrievability spot check with the KZG point-evaluation precompile (0x0a) in the same transaction as a re-post.

### 2.6 Smart contract (`contracts/BlobModelRegistry.sol`)

- **Model**: owner, status (`Uploading`/`Ready`), codec, blobCount, blobsRegistered, bytesPerBlob, totalBytes, fileSha256, manifestRoot, name.
- **BlobRef** (2 slots): versionedHash, slot, blockNumber, generation. Read with `getBlobRefs(modelId, start, count)` (paged). Storage for 1 GB is about 16k slots.
- **Gas** (in-process EVM, **verified locally**): 167k execution gas for a 3-blob append, so about 55k per blob (two fresh SSTOREs, one rolling-hash update, one log). The script sets 120k + 110k per blob as limit.
- **Prompt queue**: `submitPrompt(modelId, prompt, maxTokens, temperatureMilli, seed)` payable (tip), prompt text lives in the event, only its hash in storage; `fulfillPrompt(id, result)` by the model owner or an address allowed with `setWorker`; result in the event, `resultHash` in storage; tips are pull-payments (`withdraw`); `cancelPrompt` after 1 hour refunds. Limits: 16 KiB prompt, 32 KiB result.
- **Attestations**: `attest(modelId, verdict, report)` (verdict `Endorse` or `Flag`, report 1 to 4096 bytes, only on a `Ready` model), `revokeAttestation(modelId)`, views `getAttestation`, `attesterCount`, `getAttesters` (paged), `endorseCount`, `flagCount`. One slot per (model, attester); a new statement replaces the old one. Each attestation stores the model's final `manifestRoot`, so it always refers to one exact set of weights, and `keccak256(report)`; the report text is in the `Attested` event. Authorization is `msg.sender` only, so EIP-8141 / leanSPHINCS accounts can attest unchanged.
- 8 contract tests pass (append, ready, rolling root, every revert path, refresh, expiry views, PQ-shaped caller, prompt lifecycle, attestations, attestations from a contract account).

### 2.7 Post-quantum: EIP-8141 frame transactions and leanSPHINCS

What the spec text says (EIP-8141 as fetched 2026-12-18; draft, moving):

- Type `0x06`, payload `rlp([chain_id, nonce_keys, nonce, sender, frames, fees, blob_versioned_hashes])`; frame = `[mode, flags, target, limits, value, data]`; modes DEFAULT(0), VERIFY(1), SENDER(2), PROOF(3). Proof frames come first.
- **There is no signature field.** leanSPHINCS is checked by a PROOF frame against a protocol verifier (`LEANSPHINCS_VERIFIER`, provisional `0x81a3`); public key 36 bytes, signature 5,646 bytes, 21,200 gas.
- In a SENDER frame the caller is `tx.sender`; `ORIGIN` is the frame caller (ENTRY_POINT in DEFAULT/VERIFY frames), not the classic origin.
- A frame transaction may carry `blob_versioned_hashes`, is propagated with the EIP-7594 wrapper, and `BLOBHASH` works in non-proof frames.
- EIP-3607 is lifted for SENDER frames: a sender may be a contract account.
- EIP-8151 restricts `ecRecover`; EIP-7851 lets an EOA permanently disable ECDSA.
- At the 17 Dec 2026 Berlin ACDE the plan moved to a default account that verifies leanSPHINCS natively; the spec page I could read still showed the older "proof frame + account code" wording. Treat frame layouts as unstable.

How the contract is compatible (**verified locally** with a contract-account caller whose `tx.origin != msg.sender`):

1. Authorization is `msg.sender` only. No `ecrecover`, no EIP-712/permit-style ECDSA signatures, no `tx.origin`.
2. No "EOA only" checks (`msg.sender.code.length == 0`).
3. `postBlobs` reads `BLOBHASH`, which is valid inside a frame transaction's non-proof frames, so a PQ account can upload and refresh blobs exactly like a type-3 sender.
4. Payments are pull-based `call`, so a smart account can receive tips.

Sketch of a leanSPHINCS prompt submission (unverified, to be rebuilt against the final spec):

```
frame 0  PROOF   target LEANSPHINCS_VERIFIER   data = claim(36-byte key, 32-byte sig-hash) || signature(5646 B)
frame 1  VERIFY  target tx.sender (account)    -> APPROVE(execution+payment)
frame 2  SENDER  target Registry               data = submitPrompt(...), value = tip
```

Where this prototype stops: the TypeScript scripts send ECDSA transactions through a `CallSender` interface (`src/lib/sender.ts`). A frame-transaction sender is deliberately not shipped: the encoding and the account side changed within the last week and there is no stable leanSPHINCS signer to depend on. Implementing `CallSender` with a frame signer requires no contract change. For uploads, the same applies to `BlobPoster` (frame tx + EIP-7594 wrapper). Caveat for operations: once an EOA permanently disables ECDSA (EIP-7851) it can no longer send type-3 transactions, so migrate the uploader/worker key only with a frame-capable sender ready.

### 2.8 Retrieval: Beacon API

- **`GET /eth/v1/beacon/blob_sidecars/{block_id}` is deprecated since Fusaka/PeerDAS.** The replacement is `GET /eth/v1/beacon/blobs/{block_id}?versioned_hashes=...`, returning only blob bytes (hex, 131,072 B each) in block order. `BeaconClient` tries `/blobs` first and falls back to `/blob_sidecars` on 404/405/501. Both paths **verified locally** against a mock node.
- `block_id` = the **slot** stored in the manifest (derived from `block.timestamp`, which works even when slots were skipped, and does not depend on where an ePBS payload is stored).
- **Use a supernode** (or any node holding at least 64 of 128 columns): otherwise the node cannot reconstruct blobs and answers 503 (the client reports this explicitly). Flag names differ per client; check your client.
- **Do not trust the node**: every returned blob is re-committed locally and matched to the on-chain hash; extra or substituted blobs are dropped (**verified**: a "lying node" test yields `BlobsMissingError`, never a wrong file).
- Assembly verifies: manifest list == contract `manifestRoot`; each blob hash; final file sha-256 == on-chain `fileSha256`.
- Gloas (ePBS) is active from epoch 0 on this devnet. `/blobs/{slot}` behaviour under ePBS (when the data columns for a slot become servable, behaviour for a withheld payload) is **unverified on devnet**; `npm run probe` checks the endpoints you will use.

# Part 3. BNB Chain: New L1 devnet

The test uses plain transactions plus a read-back check, to learn what the network accepts. It does not use the registry contract.

### 3.1 Where the bytes live

- This network (chain id 1105) has no blobs, so the bytes go into transaction calldata.
- Up to about 126 KB per transaction works; 128 KB fails.
- Data was stored at several sizes, read back from the transaction input and compared with the original.
- Calldata stays in the chain history for as long as the devnet runs. The devnet itself can be reset.
- The devnet also lets existing accounts opt in to post-quantum signing while keeping the same address. We have not tested that yet.
- Script: `scripts/bnb/newl1.ts` (`npm run newl1`: `wallet`, `balance`, `bridge`, `test`). `bridge` moves a little free test BNB onto the devnet so the wallet can pay for gas.

### 3.2 What is not done on BNB Chain

No whole model yet, no registry contract, no keeper, no post-quantum test. These are the next steps on the BNB track of the roadmap.

# Part 4. Solana (Edgenet)

Edgenet is a Solana test network that runs a post-quantum build of Agave (`5.0.0-alpha.2`), opened 17 Dec 2026 and planned to last about a week. The file is stored as the **data of accounts**, and every transaction is signed with the post-quantum scheme ML-DSA-44.

### 4.1 Where the bytes live

- Each piece of the file goes into an account owned by the upgradeable BPF loader (`BPFLoaderUpgradeab1e…`), used as a plain data buffer. Its layout is a 37-byte header (4-byte enum, 1-byte option tag, 32-byte authority) followed by the data.
- Three loader instructions are used: `InitializeBuffer`, `Write(offset, bytes)` and `Close`.
- The loader limits the instruction data of a `Write` to 1,232 bytes, so a write carries about 1,216 payload bytes. We use 1,200.
- An account can hold up to 10 MiB. We use accounts of 1,000,000 bytes (the tested path was 1 MiB), so the 532,517,120-byte model becomes 533 accounts and 443,765 writes.
- The Memo program is not a way to store a model: it works up to about 2 KB and then runs out of compute because it logs its text.
- Account addresses come from the wallet seed and an index, so the same wallet always gets the same addresses. That makes the upload **resumable**: run it again and it writes only the pieces that are missing or different.
- Nothing closes the accounts after the upload. Closing one returns its rent and deletes its data.

### 4.2 Post-quantum signing

- Transactions are version 2 (SIMD-0759) with typed signatures. ML-DSA-44 uses a 1,312-byte public key and a 2,420-byte signature; the typed signature is 3,734 bytes.
- The transaction size limit is 8,192 bytes (SIMD-0742), so a 1,200-byte write fits with room to spare. Measured transaction sizes: 4,537 to 6,585 bytes.
- Version 2 messages need an explicit compute limit and loaded-accounts size limit; left at their default of 0, every transaction fails.
- The signer address is derived from the scheme and the public key. The signing library is `@noble/post-quantum`, the client library `@solana/kit` (experimental build).

### 4.3 Measured results (all on Edgenet)

| Test | Result |
|---|---|
| 20 KB in 18 transactions | 5.0 s, read back, match |
| 1 MiB in 874 transactions, 8 at a time | 157.6 s, match |
| 1 MiB in 874 transactions, 32 at a time | 32.8 s (about 27 transactions per second), match |
| Fee | flat 5,000 lamports per transaction; 4,370,000 lamports for the 1 MiB test |
| Rent | about 6.96 SOL per MB (1 MiB: 7.29923736 SOL), refunded when the account is closed (minus a 5,000-lamport fee) |
| Whole 0.8B model (plan) | 533 accounts, 443,765 writes, rent about 3,707 SOL, fees about 2.2 SOL |

The whole-model upload was running when this was written, at about 45 writes per second. The result is added to the website only after the rebuilt file's hash matches.

### 4.4 Rebuild

`npm run sol-fetch -- solana-manifest-<name>.json --out rebuilt.gguf` reads every account with `getAccountInfo` (data slice from byte 37), writes the file in order and compares its sha-256 with the manifest. It needs no wallet and no SOL.

There is no registry program on Solana yet. The expected hash comes from the manifest file, which the uploader writes and which also lists every account address. The same fingerprint is published on the website and in the Hegotá registry, so a reader can compare them.

### 4.5 Limits

- Edgenet is reset about a week after it opened. The accounts, and the model in them, go with it. The same file can be posted again.
- The rent for a model is large (about 3,700 test SOL for 0.5 GB). It is free faucet money here; real prices on a public network are not measured and we do not quote any.
- Without a registry program, nothing on chain says which accounts make up which model. That is a possible next step.

# Part 5. Running it, trust and risks

### 5.1 Inference worker (`scripts/serve.ts`)

1. Read manifest, assemble the model into `cache/` (re-used if its sha-256 matches).
2. Start `llama-server` (or attach to `LLAMA_URL`).
3. Backfill then poll `PromptSubmitted` for the model; for each prompt still `Pending` run `/completion` with `temperature = temperatureMilli/1000`, the on-chain `seed`, no prompt cache; truncate to 32 KiB at a UTF-8 boundary; `fulfillPrompt`.
4. Cursor persisted in `cache/worker-<id>.json`; replays are harmless because status is re-checked on-chain.

Trust model: the chain proves **which weights** (sha-256 + KZG-bound hashes) and **who answered**; it does not prove the answer came from those weights. Options if that matters: several workers and quorum, a bond with a dispute window, TEE attestation, zkML. Not included.

### 5.2 What attestations do and do not do (Ethereum registry)

The hash proves the file you run is the file that was posted. It cannot show the weights are free of a trained-in backdoor, because that is a property of the model's behaviour, not of its bytes. Attestations add a public, permanent place where auditors state what they tested. They do not make a model safe.

- Anyone can attest, so the number of attestations means nothing. The reader chooses whom to believe: `npm run fetch -- --model-id 1 --trust 0xAuditor1,0xAuditor2 --min-endorse 1` refuses to write the file (exit code 3) unless enough trusted attesters endorse the current `manifestRoot` and none of them flags it. Without `--trust`, fetch prints a note that only the hash was checked.
- An endorsement is only counted if its stored `manifestRoot` equals the model's current one, so a statement about other weights is ignored.
- A statement is as long-lived as the key behind it. With leanSPHINCS accounts (EIP-8141) the authorship of an old audit stays unforgeable after quantum computers arrive; the contract itself needs no change for that.
- `npm run attest -- --model-id 1 --verdict endorse --report-file eval.md`, `--verdict flag --text "..."`, `--revoke`, `--list`.
- Not covered: reputation of auditors, payment for audits, dispute resolution, and verifying that the report text is true.

### 5.3 Runbook

**Ethereum (Hegotá devnet-0)**

```bash
npm install && npm run compile && npm test       # 19 tests
export RPC_URL=... BEACON_URL=... PRIVATE_KEY=0x...
npm run probe                                     # endpoints, chain id, supernode check
npm run deploy                                    # prints REGISTRY=...
export REGISTRY=0x...
npm run upload -- --file tiny.gguf --name tiny --blobs-per-block 12
npm run fetch  -- --model-id 1 --out check.gguf   # round trip
npm run keepalive -- --model-id 1 --loop          # run from day 0, every 6 h it checks ages
npm run serve  -- --model-id 1                    # inference worker
```

Node requirements: a **supernode** (or at least 64 columns) for reads; an EL that accepts type-3 transactions with the v1 wrapper; for permanence beyond 18 days either the keeper or an archive node.

**Solana (Edgenet)**

```bash
npm run sol -- wallet                      # make a throwaway post-quantum wallet (.env.sol)
npm run sol -- airdrop 10                  # free test SOL
npm run sol -- buffer 1024                 # 1 MB test: write, read back, check, close
npm run sol-upload -- model.gguf --name qwen3.5-0.8b   # whole file (hours; can be stopped and resumed)
npm run sol-fetch -- solana-manifest-qwen3.5-0.8b.json --out rebuilt.gguf
```

**BNB New L1 devnet**

```bash
npm run newl1         # calldata on BNB New L1 devnet, read back
```

### 5.4 Open risks

1. Not run against a live devnet (probe script exists for exactly this).
2. Gloas/ePBS blob-serving behaviour and Beacon API availability on public devnet endpoints (ethpandaops protects its node APIs with auth); you probably need your own supernode.
3. Execution-fee dominated cost; the default tip of 1 gwei is large for a devnet.
4. Frame-transaction signing is not implemented (spec in flux).
5. Keeper liveness is the single point of permanence; no on-chain incentive is included.
6. The devnet itself can be reset.
7. Attestations are only as good as the auditors the reader trusts; the registry does not verify any claim in a report.
8. Solana: no registry program yet, so the manifest file is the only list of accounts; Edgenet resets about weekly.
9. BNB Chain: blob retention is not measured, and no whole model has been stored there yet.
10. Only Solana was tested with post-quantum signatures. Other chains still sign with ECDSA.

# Part 6. Sources

- EIP-8141 Frame Transaction: https://eips.ethereum.org/EIPS/eip-8141
- hegota-devnet-0 landing and spec: https://hegota-devnet-0.ethpandaops.io/ , https://notes.ethereum.org/@ethpandaops/hegota-devnet-0
- Genesis and CL config: https://config.hegota-devnet-0.ethpandaops.io/el/genesis.json , https://config.hegota-devnet-0.ethpandaops.io/cl/config.yaml
- Launch coverage: https://crypto.news/ethereum-launches-quantum-resistant-hegota-devnet-ahead-of-2027-upgrade/ , https://www.cryptotimes.io/2026/12/14/ethereum-launches-hegota-devnet-0-for-post-quantum-security-tests/
- Berlin ACDE account decision: https://crypto.news/ethereum-native-quantum-resistant-accounts
- `/eth/v1/beacon/blobs` and deprecation of `blob_sidecars`: https://docs.chainstack.com/reference/getblobsbyblockid , https://github.com/scroll-tech/go-ethereum/pull/1244
- BPO2 (target 14 / max 21): https://www.theblock.co/news/business/2026-01-07-ethereum-rolls-out-final-planned-blob-parameters-only-fork-as-final-step-in-fusaka-upgrade-384709
- Blob retrieval after Fusaka, supernodes, retention: https://ethereum-magicians.org/t/blob-retrieval-guarantee-post-fusaka/25822 , https://ethereum.github.io/consensus-specs/fulu/validator/
- viem cell-proof support (PR, not in the installed 2.58 release): https://github.com/wevm/viem/pull/4022
- Solana: SIMD-0759 (version 2 transactions with typed signatures), SIMD-0742 (8,192-byte transaction limit) and the Edgenet announcement of 17 Dec 2026. The loader limits and account layout above were measured by us on Edgenet.
