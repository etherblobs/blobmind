<p align="center"><img src="docs/banner.png" alt="Blobmind: an AI model that lives on post-quantum-ready chains" width="100%"></p>

<p align="center">
  <a href="https://github.com/etherblobs/blobmind/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/etherblobs/blobmind/ci.yml?branch=main&label=CI&labelColor=1E1650" alt="CI"></a>
  <a href="https://github.com/etherblobs/blobmind/actions/workflows/pages.yml"><img src="https://img.shields.io/github/actions/workflow/status/etherblobs/blobmind/pages.yml?branch=main&label=site&labelColor=1E1650" alt="Site deploy"></a>
  <img src="https://img.shields.io/badge/Hegot%C3%A1-devnet--0%20live-3B2FC9?labelColor=1E1650" alt="Hegotá devnet-0 live">
  <img src="https://img.shields.io/badge/EIP-4844%20blobs-3B2FC9?labelColor=1E1650" alt="EIP-4844 blobs">
  <img src="https://img.shields.io/badge/model-Qwen3.5%20GGUF-3B2FC9?labelColor=1E1650" alt="Qwen3.5 GGUF">
  <img src="https://img.shields.io/badge/Solidity-%5E0.8.24-3B2FC9?labelColor=1E1650" alt="Solidity">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/etherblobs/blobmind?color=3B2FC9&labelColor=1E1650" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://blobmind.eth.limo"><b>Website</b></a> ·
  <a href="https://blobmind.eth.limo/guide.html"><b>Try it</b></a> ·
  <a href="https://blobmind.eth.limo/models.html"><b>Models</b></a> ·
  <a href="docs/ARCHITECTURE.md"><b>Architecture</b></a> ·
  <a href="https://dora.hegota-devnet-0.ethpandaops.io/search?q=0xd34a521163e68e3d55347046c21588775c7d47ea"><b>Registry on Dora</b></a>
</p>

**Store an open-weight language model on public blockchains, anchor it with an on-chain manifest, and let anyone rebuild and verify the exact file.** Live on Ethereum's Hegotá devnet-0 as EIP-4844 blobs, with BNB New L1 devnet (calldata) and Solana Edgenet (post-quantum signatures, ML-DSA-44) tested.

- Site: https://blobmind.eth.limo (mirror: https://etherblobs.github.io/blobmind)
- Explorer: [registry contract on Dora](https://dora.hegota-devnet-0.ethpandaops.io/search?q=0xd34a521163e68e3d55347046c21588775c7d47ea) (devnet beacon explorer; it does not verify Solidity source, see the [audits page](https://blobmind.eth.limo/audits.html) to check the code yourself). Endpoints: [RPC](https://rpc.hegota-devnet-0.ethpandaops.io), [beacon](https://beacon.hegota-devnet-0.ethpandaops.io), [devnet page](https://hegota-devnet-0.ethpandaops.io)
- Model: [Qwen3.5-35B-A3B](https://unsloth.ai/docs/models/qwen3.5#qwen3.5-35b-a3b) as a GGUF file
- Status: **live on hegota-devnet-0.** Qwen3.5-0.8B (Q4_K_M, 532,517,120 bytes, 4,194 blobs) is uploaded and `Ready` in the registry `0xd34a521163e68e3d55347046c21588775c7d47ea` (model id 2, sha-256 `bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517`). Cost was about 0.0078 ETH at ~231k gas per blob. Read back from a beacon node, the rebuilt file's SHA-256 matches the one stored on-chain, and the model answers on an 8 GB laptop. The 35B upload is in progress.

## Proof on the explorers

| Network | Status | Open it on an explorer |
|---|---|---|
| Hegotá devnet-0 | Live: Qwen3.5-0.8B, model #2, `Ready` | [Registry contract `0xd34a…47ea`](https://dora.hegota-devnet-0.ethpandaops.io/search?q=0xd34a521163e68e3d55347046c21588775c7d47ea) · [Model uploader](https://dora.hegota-devnet-0.ethpandaops.io/search?q=0x61A6A33e0E34D8226E9E82b9a62DFCf475aF130e) |
| BNB New L1 devnet | Tested: up to about 126 KB per transaction as calldata | [Test wallet `0x1407…6Ef2` on newL1Trace](https://3c88a668d99f13eb2b89.com/address/0x1407229355dC0BC1852d2CDD9f39154537716Ef2) (by NodeReal, linked from the [BNB Chain docs](https://docs.bnbchain.org/newl1/get-started/network-info/)) |
| Solana Edgenet | Live: whole Qwen3.5-0.8B in 533 accounts, rebuilt from the chain, fingerprint matched | [Test wallet `9eLP…D7ap`](https://explorer.solana.com/address/9eLP5RC4Pe1ZLT1oX5yKC3RbBxfBarch2ezCMomrD7ap?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com) on Solana Explorer, custom cluster `https://edgenet.solana.com` |

The website also shows the model as dots on the home page (one per blob on Hegotá, one per account on Solana), each linking to its explorer page. The lists behind them are `site/manifests/hegota-*.json` and `site/manifests/solana-*.json`; a chain's tab appears once its list is published. The full Solana list is on `solana-accounts.html`.

The guide page (`guide.html`) has a chain picker under the "On your computer / In your browser" tabs. Ethereum and Solana each get their own download steps; BNB New L1 has no download guide (the whole model is not there), so it shows the storage test and the explorer link instead. Picking another chain plays a short page-opening animation on the guide so it is clear the content changed (a plain fade when the visitor prefers reduced motion).

## How it works

1. **Split** the `.gguf` into blobs of 126,976 payload bytes (31 bytes per field element).
2. **Post** them in EIP-4844 transactions (up to 6 blobs each) to `BlobModelRegistry`. The contract reads each versioned hash with `BLOBHASH`, derives the slot from the block timestamp and keeps a rolling `manifestRoot`.
3. **Keep** them alive: consensus clients prune blobs after about 18 days, so a keeper re-posts identical bytes before then. Identical bytes give an identical hash, and the contract accepts a refresh only if the hash matches.
4. **Rebuild** with the Beacon API. Every blob is re-hashed locally and the final SHA-256 must match the one stored on-chain. The beacon node is not trusted.
5. **Audit**: anyone can publish an endorse or flag tied to the exact weights. Readers choose whom to trust with `fetch --trust`.

Details, capacity math and open risks: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Honest limits

- Blobs expire, so nothing is permanent on a devnet. A devnet can be reset when the next one launches.
- The chain proves which weights were posted, not that they are free of a backdoor. Audits are opinions.
- The frame-transaction (EIP-8141, leanSPHINCS) sender is not implemented. The contract authorizes with `msg.sender` only, so it needs no change.
- KZG commitments are not post-quantum. File integrity rests on per-blob hashes and the final SHA-256.

## Roadmap

Follow Hegotá from devnet to devnet, keep testing other chains (BNB New L1 devnet, Solana Edgenet), then testnet and mainnet if the upgrade ships. The mainnet goal is a permanent copy stored as contract code, with blobs as the fast way to go live. See the [roadmap page](https://blobmind.eth.limo/roadmap.html).

## Layout

```
contracts/BlobModelRegistry.sol   manifest, attestations, prompt queue
src/lib/    codec, kzg (cell proofs), blobtx (EIP-7594 wrapper), beacon client, assembler, poster, inference
scripts/    deploy upload fetch keepalive serve attest probe plan   (Hegota devnet tools)
scripts/bnb/     newl1 (BNB New L1 devnet calldata test)
scripts/hegota-manifest.ts  writes site/manifests/hegota-*.json, the blob to transaction list behind the home page dots
scripts/solana/  sol (storage tests), upload and fetch (whole model on Solana Edgenet), post-quantum ML-DSA-44
test/       codec, contract (in-process EVM), pipeline (blob tx + mock beacon node)
site/       static website (served on ENS and GitHub Pages)
docs/       architecture
```

## Quick start

```bash
npm install            # also compiles the contract into artifacts/
npm run typecheck && npm test
npm run plan -- 300e6 1e9   # blobs, blocks and cost for a given file size
```

Copy `.env.example` to `.env` and set `RPC_URL`, `BEACON_URL`, `PRIVATE_KEY` (use a throwaway key), `REGISTRY`; optional `CHAIN_ID`, `PRIORITY_FEE_WEI`, `LLAMA_URL`, `LLAMA_SERVER_BIN`, `TRUSTED_ATTESTERS`.

```bash
npm run probe                                   # check chain id, blob support, beacon blobs endpoint
npm run deploy                                  # deploy the registry
npm run upload -- --file model.gguf --name qwen # post blobs
npm run keepalive -- --loop                     # re-post before expiry
npm run fetch -- --model-id 1 --trust 0xAuditor # rebuild and verify
npm run attest -- --model-id 1 --verdict endorse --report-file eval.md
```

Other chains (test networks, throwaway wallets only):

```bash
npm run sol -- wallet && npm run sol -- airdrop 10                  # Solana Edgenet, post-quantum ML-DSA-44 key in .env.sol
npm run sol-upload -- model.gguf --name qwen3.5-0.8b                # whole file into accounts (hours; can be resumed)
npm run sol-fetch -- site/manifests/solana-qwen3.5-0.8b.json --out m.gguf  # rebuild and compare the sha-256 (no wallet needed)
npm run hegota-manifest -- --model-id 2                                # list the transactions that carry the blobs (feeds the dots on the home page)
npm run newl1 -- test                                               # calldata on BNB New L1 devnet, read back
```


## License

MIT
