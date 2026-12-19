// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title BlobModelRegistry
/// @notice On-chain manifest for a model file stored as EIP-4844 blobs, plus a
///         prompt/result queue served by an off-chain inference worker.
///
/// How the manifest is built (trust model):
///   The uploader sends a blob transaction (type 0x03, or an EIP-8141 frame
///   transaction that carries blob hashes) whose `to` is this contract and
///   whose calldata is `postBlobs(modelId, startIndex, count)`. The contract
///   reads the versioned hashes with the BLOBHASH opcode, so a versioned hash
///   in the manifest can only come from a blob that was really carried by that
///   transaction. The slot is derived from `block.timestamp`, never from
///   calldata. Nothing in the manifest is caller-asserted.
///
/// Blob pruning:
///   Consensus clients keep blob data for MIN_EPOCHS_FOR_BLOB_SIDECARS_REQUESTS
///   (4096 epochs, about 18.2 days at 12 s slots). The versioned hash lives in
///   the execution layer for ever; the bytes do not. A blob with identical bytes
///   has an identical versioned hash, so `postBlobs` on an index that is already
///   registered is a "refresh": the contract checks the hash is unchanged and
///   records the new slot/generation. Off-chain keepers call it before expiry.
///
/// Post-quantum compatibility (EIP-8141 frame transactions / leanSPHINCS):
///   * Authorization uses `msg.sender` only. There is no `ecrecover`, no
///     EIP-712/permit style ECDSA signature, no `tx.origin`.
///     In a frame transaction `ORIGIN` is the frame caller (ENTRY_POINT in
///     DEFAULT/VERIFY frames), and `ecrecover` is being restricted (EIP-8151).
///   * There is no "caller must be an EOA" rule (`msg.sender.code.length == 0`).
///     Under EIP-8141 a SENDER frame may come from an account that has code
///     (an EIP-7851 delegate or a PQ smart account), so such a check would lock
///     post-quantum accounts out.
///   * `BLOBHASH` works in non-proof frames, so a frame transaction carrying
///     blob hashes can call `postBlobs` exactly like a type-0x03 transaction.
contract BlobModelRegistry {
    // ---------------------------------------------------------------- consts
    uint8 public constant CODEC_FE31 = 1; // 31 payload bytes per 32-byte field element
    uint32 public constant BYTES_PER_BLOB_FE31 = 4096 * 31; // 126_976
    uint256 public constant MAX_BLOBS_PER_TX = 6; // Osaka per-transaction cap
    uint256 public constant RETENTION_EPOCHS = 4096; // MIN_EPOCHS_FOR_BLOB_SIDECARS_REQUESTS
    uint256 public constant SLOTS_PER_EPOCH = 32;
    uint256 public constant RETENTION_SLOTS = RETENTION_EPOCHS * SLOTS_PER_EPOCH; // 131_072

    uint256 public constant MAX_PROMPT_BYTES = 16 * 1024;
    uint256 public constant MAX_RESULT_BYTES = 32 * 1024;
    uint64 public constant CANCEL_DELAY = 1 hours;
    uint256 public constant MAX_REPORT_BYTES = 4 * 1024;

    /// @notice Beacon genesis time (unix seconds). Read it from
    ///         /eth/v1/beacon/genesis when deploying.
    uint64 public immutable GENESIS_TIME;
    uint32 public immutable SECONDS_PER_SLOT;

    // ----------------------------------------------------------------- types
    enum ModelStatus {
        None,
        Uploading,
        Ready
    }

    struct Model {
        address owner;
        ModelStatus status;
        uint8 codec;
        uint32 blobCount; // declared total
        uint32 blobsRegistered; // appended so far
        uint32 bytesPerBlob; // payload bytes per blob under `codec`
        uint64 totalBytes; // exact size of the .gguf
        bytes32 fileSha256; // sha-256 of the whole file
        bytes32 manifestRoot; // rolling keccak256 over versioned hashes, in index order
        string name;
    }

    /// 2 storage slots.
    struct BlobRef {
        bytes32 versionedHash;
        uint64 slot; // beacon slot of the newest posting
        uint64 blockNumber; // execution block of the newest posting
        uint32 generation; // 1 = first posting, +1 per refresh
    }

    /// A statement about the exact weights of a Ready model.
    enum Verdict {
        None, // no statement (or revoked)
        Endorse, // "I evaluated these weights and found nothing wrong"
        Flag // "I found a problem with these weights"
    }

    /// One slot per (model, attester). Bound to the manifestRoot that was final when it was made,
    /// so it always refers to one specific set of weights.
    struct Attestation {
        Verdict verdict;
        uint32 revision; // 1 on first statement, +1 per change or revoke
        uint64 updatedAt; // block.timestamp of the latest change
        bytes32 manifestRoot;
        bytes32 reportHash; // keccak256 of the report text (the text is in the event log)
    }

    enum PromptStatus {
        None,
        Pending,
        Fulfilled,
        Cancelled
    }

    struct Prompt {
        address requester;
        PromptStatus status;
        uint64 modelId;
        uint64 submittedAt;
        uint128 tip;
        bytes32 promptHash;
        bytes32 resultHash;
        address worker;
    }

    // --------------------------------------------------------------- storage
    uint256 public nextModelId = 1;
    uint256 public nextPromptId = 1;

    mapping(uint256 => Model) private _models;
    mapping(uint256 => mapping(uint32 => BlobRef)) private _refs;
    mapping(uint256 => mapping(address => bool)) public isWorker;
    mapping(uint256 => Prompt) public prompts;
    mapping(address => uint256) public withdrawable;

    mapping(uint256 => mapping(address => Attestation)) private _attestations;
    mapping(uint256 => address[]) private _attesters; // everyone who ever attested, in order
    mapping(uint256 => uint32) public endorseCount;
    mapping(uint256 => uint32) public flagCount;

    // ---------------------------------------------------------------- events
    event ModelCreated(
        uint256 indexed modelId,
        address indexed owner,
        string name,
        uint64 totalBytes,
        uint32 blobCount,
        bytes32 fileSha256,
        uint8 codec,
        uint32 bytesPerBlob
    );
    event BlobPosted(
        uint256 indexed modelId,
        uint32 indexed index,
        bytes32 versionedHash,
        uint64 slot,
        uint64 blockNumber,
        uint32 generation
    );
    event ModelReady(uint256 indexed modelId, bytes32 manifestRoot);
    event WorkerSet(uint256 indexed modelId, address indexed worker, bool allowed);
    event Attested(
        uint256 indexed modelId,
        address indexed attester,
        Verdict verdict,
        bytes32 manifestRoot,
        bytes32 reportHash,
        uint32 revision,
        bytes report
    );
    event AttestationRevoked(uint256 indexed modelId, address indexed attester, uint32 revision);
    event PromptSubmitted(
        uint256 indexed promptId,
        uint256 indexed modelId,
        address indexed requester,
        bytes prompt,
        uint32 maxTokens,
        uint16 temperatureMilli,
        uint32 seed,
        uint128 tip
    );
    event PromptFulfilled(uint256 indexed promptId, address indexed worker, bytes32 resultHash, bytes result);
    event PromptCancelled(uint256 indexed promptId);
    event Withdrawn(address indexed account, uint256 amount);

    // ---------------------------------------------------------------- errors
    error UnknownModel();
    error NotOwner();
    error NotWorker();
    error BadCount();
    error OutOfRange();
    error GapInUpload(uint32 index, uint32 registered);
    error MissingBlob(uint256 position);
    error ExtraBlob(uint256 position);
    error HashMismatch(uint32 index);
    error BadParams();
    error ModelNotReady();
    error UnknownPrompt();
    error NotPending();
    error TooLarge();
    error TooEarly();
    error NotRequester();
    error NothingToWithdraw();
    error TransferFailed();
    error BeforeGenesis();
    error BadVerdict();
    error NoAttestation();

    constructor(uint64 genesisTime, uint32 secondsPerSlot) {
        if (secondsPerSlot == 0) revert BadParams();
        GENESIS_TIME = genesisTime;
        SECONDS_PER_SLOT = secondsPerSlot;
    }

    // ------------------------------------------------------------- slot math
    function currentSlot() public view returns (uint64) {
        if (block.timestamp < GENESIS_TIME) revert BeforeGenesis();
        return uint64((block.timestamp - GENESIS_TIME) / SECONDS_PER_SLOT);
    }

    // ----------------------------------------------------------------- model
    /// @notice Declare a model. Blobs are attached afterwards with `postBlobs`.
    function createModel(
        string calldata name,
        uint64 totalBytes,
        bytes32 fileSha256,
        uint32 blobCount
    ) external returns (uint256 modelId) {
        // Only codec 1 exists today; the field is there so the format can evolve.
        uint32 per = BYTES_PER_BLOB_FE31;
        if (totalBytes == 0 || blobCount == 0) revert BadParams();
        // blobCount must be exactly ceil(totalBytes / per)
        if (uint256(blobCount) != (uint256(totalBytes) + per - 1) / per) revert BadParams();

        modelId = nextModelId++;
        Model storage m = _models[modelId];
        m.owner = msg.sender;
        m.status = ModelStatus.Uploading;
        m.codec = CODEC_FE31;
        m.blobCount = blobCount;
        m.bytesPerBlob = per;
        m.totalBytes = totalBytes;
        m.fileSha256 = fileSha256;
        m.name = name;
        emit ModelCreated(modelId, msg.sender, name, totalBytes, blobCount, fileSha256, CODEC_FE31, per);
    }

    /// @notice Must be sent in a transaction that carries exactly `count` blobs.
    ///         Blob i of the transaction maps to manifest index `startIndex + i`.
    ///         Index == blobsRegistered appends; index < blobsRegistered refreshes
    ///         (the hash must match); anything beyond is a gap and reverts.
    function postBlobs(uint256 modelId, uint32 startIndex, uint256 count) external {
        Model storage m = _models[modelId];
        if (m.owner == address(0)) revert UnknownModel();
        if (msg.sender != m.owner) revert NotOwner();
        if (count == 0 || count > MAX_BLOBS_PER_TX) revert BadCount();
        if (uint256(startIndex) + count > m.blobCount) revert OutOfRange();
        // The transaction must carry exactly `count` blobs, no more.
        if (blobhash(count) != bytes32(0)) revert ExtraBlob(count);

        uint64 slot = currentSlot();
        uint64 bn = uint64(block.number);
        uint32 reg = m.blobsRegistered;
        bytes32 root = m.manifestRoot;

        for (uint256 i = 0; i < count; ++i) {
            bytes32 h = blobhash(i);
            if (h == bytes32(0)) revert MissingBlob(i);
            uint32 idx = startIndex + uint32(i);
            BlobRef storage r = _refs[modelId][idx];

            if (idx < reg) {
                if (r.versionedHash != h) revert HashMismatch(idx);
                r.slot = slot;
                r.blockNumber = bn;
                unchecked {
                    r.generation += 1;
                }
            } else if (idx == reg) {
                r.versionedHash = h;
                r.slot = slot;
                r.blockNumber = bn;
                r.generation = 1;
                root = keccak256(abi.encodePacked(root, h));
                unchecked {
                    reg += 1;
                }
            } else {
                revert GapInUpload(idx, reg);
            }
            emit BlobPosted(modelId, idx, h, slot, bn, r.generation);
        }

        m.blobsRegistered = reg;
        m.manifestRoot = root;
        if (reg == m.blobCount && m.status != ModelStatus.Ready) {
            m.status = ModelStatus.Ready;
            emit ModelReady(modelId, root);
        }
    }

    function setWorker(uint256 modelId, address worker, bool allowed) external {
        Model storage m = _models[modelId];
        if (m.owner == address(0)) revert UnknownModel();
        if (msg.sender != m.owner) revert NotOwner();
        isWorker[modelId][worker] = allowed;
        emit WorkerSet(modelId, worker, allowed);
    }

    // ----------------------------------------------------------------- views
    function getModel(uint256 modelId) external view returns (Model memory) {
        Model memory m = _models[modelId];
        if (m.owner == address(0)) revert UnknownModel();
        return m;
    }

    function getBlobRef(uint256 modelId, uint32 index) external view returns (BlobRef memory) {
        return _refs[modelId][index];
    }

    /// @notice Paged read, so a client can pull the whole manifest without hitting RPC limits.
    function getBlobRefs(uint256 modelId, uint32 start, uint32 count) external view returns (BlobRef[] memory out) {
        Model storage m = _models[modelId];
        if (m.owner == address(0)) revert UnknownModel();
        uint32 end = start + count;
        if (end > m.blobsRegistered) end = m.blobsRegistered;
        if (start >= end) return new BlobRef[](0);
        out = new BlobRef[](end - start);
        for (uint32 i = start; i < end; ++i) {
            out[i - start] = _refs[modelId][i];
        }
    }

    /// @notice First slot at which the consensus layer may have pruned this blob.
    function expiresAtSlot(uint256 modelId, uint32 index) public view returns (uint64) {
        return _refs[modelId][index].slot + uint64(RETENTION_SLOTS);
    }

    /// @notice True while the blob should still be retrievable from the beacon API.
    function isRetrievable(uint256 modelId, uint32 index) external view returns (bool) {
        BlobRef storage r = _refs[modelId][index];
        if (r.versionedHash == bytes32(0)) return false;
        return currentSlot() < r.slot + uint64(RETENTION_SLOTS);
    }

    // ----------------------------------------------------------- attestations
    /// @notice Publish a statement about the weights of a Ready model. Anyone may attest;
    ///         what an attestation is worth depends on who made it, and readers choose whom
    ///         to trust (see `scripts/fetch.ts --trust`). Calling again replaces your
    ///         previous statement. The report text lives in the event log, hashed in storage.
    ///         Authorization is msg.sender only, so EIP-8141 / leanSPHINCS accounts work as is:
    ///         the signature check happens in the account's validation frame, not here.
    function attest(uint256 modelId, Verdict verdict, bytes calldata report) external {
        Model storage m = _models[modelId];
        if (m.owner == address(0)) revert UnknownModel();
        if (m.status != ModelStatus.Ready) revert ModelNotReady();
        if (verdict != Verdict.Endorse && verdict != Verdict.Flag) revert BadVerdict();
        if (report.length == 0) revert BadParams();
        if (report.length > MAX_REPORT_BYTES) revert TooLarge();

        Attestation storage a = _attestations[modelId][msg.sender];
        if (a.revision == 0) _attesters[modelId].push(msg.sender);
        _uncount(modelId, a.verdict);

        bytes32 rh = keccak256(report);
        a.verdict = verdict;
        a.updatedAt = uint64(block.timestamp);
        a.manifestRoot = m.manifestRoot;
        a.reportHash = rh;
        unchecked {
            a.revision += 1;
        }
        if (verdict == Verdict.Endorse) endorseCount[modelId] += 1;
        else flagCount[modelId] += 1;
        emit Attested(modelId, msg.sender, verdict, m.manifestRoot, rh, a.revision, report);
    }

    /// @notice Withdraw your statement. The history stays in the event log.
    function revokeAttestation(uint256 modelId) external {
        Attestation storage a = _attestations[modelId][msg.sender];
        if (a.verdict == Verdict.None) revert NoAttestation();
        _uncount(modelId, a.verdict);
        a.verdict = Verdict.None;
        a.updatedAt = uint64(block.timestamp);
        unchecked {
            a.revision += 1;
        }
        emit AttestationRevoked(modelId, msg.sender, a.revision);
    }

    function _uncount(uint256 modelId, Verdict v) private {
        if (v == Verdict.Endorse) endorseCount[modelId] -= 1;
        else if (v == Verdict.Flag) flagCount[modelId] -= 1;
    }

    function getAttestation(uint256 modelId, address attester) external view returns (Attestation memory) {
        return _attestations[modelId][attester];
    }

    function attesterCount(uint256 modelId) external view returns (uint256) {
        return _attesters[modelId].length;
    }

    /// @notice Paged list of everyone who ever attested (including those who revoked).
    function getAttesters(uint256 modelId, uint256 start, uint256 count) external view returns (address[] memory out) {
        address[] storage all = _attesters[modelId];
        uint256 end = start + count;
        if (end > all.length) end = all.length;
        if (start >= end) return new address[](0);
        out = new address[](end - start);
        for (uint256 i = start; i < end; ++i) out[i - start] = all[i];
    }

    // ---------------------------------------------------------------- prompts
    function submitPrompt(
        uint256 modelId,
        bytes calldata prompt,
        uint32 maxTokens,
        uint16 temperatureMilli,
        uint32 seed
    ) external payable returns (uint256 promptId) {
        Model storage m = _models[modelId];
        if (m.owner == address(0)) revert UnknownModel();
        if (m.status != ModelStatus.Ready) revert ModelNotReady();
        if (prompt.length == 0 || prompt.length > MAX_PROMPT_BYTES) revert TooLarge();
        if (maxTokens == 0 || msg.value > type(uint128).max) revert BadParams();

        promptId = nextPromptId++;
        prompts[promptId] = Prompt({
            requester: msg.sender, // PQ-safe: the frame's caller, not tx.origin
            status: PromptStatus.Pending,
            modelId: uint64(modelId),
            submittedAt: uint64(block.timestamp),
            tip: uint128(msg.value),
            promptHash: keccak256(prompt),
            resultHash: bytes32(0),
            worker: address(0)
        });
        emit PromptSubmitted(promptId, modelId, msg.sender, prompt, maxTokens, temperatureMilli, seed, uint128(msg.value));
    }

    function fulfillPrompt(uint256 promptId, bytes calldata result) external {
        Prompt storage p = prompts[promptId];
        if (p.status == PromptStatus.None) revert UnknownPrompt();
        if (p.status != PromptStatus.Pending) revert NotPending();
        if (result.length > MAX_RESULT_BYTES) revert TooLarge();
        Model storage m = _models[p.modelId];
        if (msg.sender != m.owner && !isWorker[p.modelId][msg.sender]) revert NotWorker();

        p.status = PromptStatus.Fulfilled;
        p.worker = msg.sender;
        bytes32 rh = keccak256(result);
        p.resultHash = rh;
        if (p.tip != 0) withdrawable[msg.sender] += p.tip; // pull payment
        emit PromptFulfilled(promptId, msg.sender, rh, result);
    }

    /// @notice Requester can take the prompt back (and the tip) if nobody served it in time.
    function cancelPrompt(uint256 promptId) external {
        Prompt storage p = prompts[promptId];
        if (p.status == PromptStatus.None) revert UnknownPrompt();
        if (p.status != PromptStatus.Pending) revert NotPending();
        if (msg.sender != p.requester) revert NotRequester();
        if (block.timestamp < uint256(p.submittedAt) + CANCEL_DELAY) revert TooEarly();

        p.status = PromptStatus.Cancelled;
        if (p.tip != 0) withdrawable[msg.sender] += p.tip;
        emit PromptCancelled(promptId);
    }

    /// @notice Pull payments. Works for contract/PQ accounts too (plain call, no gas stipend limit).
    function withdraw() external {
        uint256 amt = withdrawable[msg.sender];
        if (amt == 0) revert NothingToWithdraw();
        withdrawable[msg.sender] = 0;
        (bool ok, ) = msg.sender.call{value: amt}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(msg.sender, amt);
    }
}
