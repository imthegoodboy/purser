// Sources flattened with hardhat v3.23.0 https://hardhat.org

// SPDX-License-Identifier: MIT

// File contracts/HybridTx.sol

// Original license: SPDX_License_Identifier: MIT
pragma solidity ^0.8.28;

/// @title HybridTx
/// @notice Reads a QoreChain native (Cosmos-lane) transaction that carries the
///         hybrid secp256k1 + ML-DSA-87 signature extension, entirely from
///         calldata, and rebuilds the values a contract needs to check it:
///
///         - the memo (TxBody field 2),
///         - the ML-DSA-87 signature (TxBody field 1023, `PQCHybridSignature`),
///         - the exact bytes the ML-DSA-87 key signed ("hybrid sign bytes v2"):
///             "qorechain-pqc-hybrid-v2" || be64(len chainId) || chainId
///             || be32(len body') || body' || be32(len authInfo) || authInfo
///           where body' is the TxBody with the PQC extension field removed,
///         - the native transaction hash: sha256 of the TxRaw encoding
///             0x0a len body || 0x12 len authInfo || 0x1a len signature.
///
///         The ML-DSA-87 signature itself is checked by the caller through the
///         QoreChain `pqcVerify` precompile.
library HybridTx {
    error MalformedTx();
    error MissingPqcSignature();
    error DuplicatePqcSignature();
    error UnsupportedPqcAlgorithm(uint256 algorithmId);
    error UnexpectedPqcSignatureLength(uint256 length);

    /// FIPS 204: every ML-DSA-87 signature is exactly this long.
    uint256 internal constant ML_DSA_87_SIGNATURE_BYTES = 4627;

    /// keccak256 of the extension's protobuf type URL.
    bytes32 private constant PQC_EXT_TYPE_HASH = keccak256("/qorechain.pqc.v1.PQCHybridSignature");

    /// Domain prefix of the v2 hybrid sign bytes (x/pqc/types.HybridSignBytes).
    bytes private constant SIGN_BYTES_DOMAIN = "qorechain-pqc-hybrid-v2";

    /// `algorithm_id` of ML-DSA-87 (Dilithium-5) in the PQC module.
    uint256 internal constant ALG_ML_DSA_87 = 1;

    uint256 private constant FIELD_MEMO = 2;
    uint256 private constant FIELD_EXTENSION_OPTIONS = 1023;

    struct Parsed {
        /// The bytes the ML-DSA-87 key signed.
        bytes signBytes;
        /// sha256 of the TxRaw: the transaction hash explorers show.
        bytes32 txHash;
        /// Offsets of the memo inside `body` (empty when the tx has no memo).
        uint256 memoStart;
        uint256 memoEnd;
        /// Offsets of the ML-DSA-87 signature inside `body`.
        uint256 sigStart;
        uint256 sigEnd;
    }

    /// @param body         TxRaw.body_bytes, with the PQC extension still inside.
    /// @param authInfo     TxRaw.auth_info_bytes.
    /// @param classicalSig TxRaw.signatures[0] (the 64-byte secp256k1 r||s).
    /// @param chainId      The native chain id, e.g. "qorechain-diana".
    function parse(
        bytes calldata body,
        bytes calldata authInfo,
        bytes calldata classicalSig,
        bytes memory chainId
    ) internal pure returns (Parsed memory p) {
        uint256 len = body.length;
        uint256 pos;
        uint256 extStart;
        uint256 extEnd;
        bool found;

        while (pos < len) {
            uint256 fieldStart = pos;
            uint256 key;
            (key, pos) = _varint(body, pos);
            uint256 num = key >> 3;
            uint256 wire = key & 7;

            if (wire == 2) {
                uint256 l;
                (l, pos) = _varint(body, pos);
                if (l > len - pos) revert MalformedTx();
                uint256 end = pos + l;

                if (num == FIELD_MEMO) {
                    p.memoStart = pos;
                    p.memoEnd = end;
                } else if (num == FIELD_EXTENSION_OPTIONS) {
                    (bool isPqc, uint256 sigStart, uint256 sigEnd) = _readExtension(body, pos, end);
                    if (isPqc) {
                        if (found) revert DuplicatePqcSignature();
                        found = true;
                        extStart = fieldStart;
                        extEnd = end;
                        p.sigStart = sigStart;
                        p.sigEnd = sigEnd;
                    }
                }
                pos = end;
            } else if (wire == 0) {
                (, pos) = _varint(body, pos);
            } else if (wire == 1) {
                pos += 8;
            } else if (wire == 5) {
                pos += 4;
            } else {
                revert MalformedTx();
            }
        }
        if (pos != len) revert MalformedTx();
        if (!found) revert MissingPqcSignature();

        bytes memory bodyWithoutExt = bytes.concat(body[:extStart], body[extEnd:]);
        p.signBytes = abi.encodePacked(
            SIGN_BYTES_DOMAIN,
            uint64(chainId.length),
            chainId,
            uint32(bodyWithoutExt.length),
            bodyWithoutExt,
            uint32(authInfo.length),
            authInfo
        );
        p.txHash = sha256(
            abi.encodePacked(
                bytes1(0x0a),
                _encodeVarint(len),
                body,
                bytes1(0x12),
                _encodeVarint(authInfo.length),
                authInfo,
                bytes1(0x1a),
                _encodeVarint(classicalSig.length),
                classicalSig
            )
        );
    }

    /// Reads one `extension_options` entry (a protobuf `Any`). Returns whether
    /// it is the PQC hybrid signature and, if so, where its signature bytes are.
    function _readExtension(bytes calldata body, uint256 start, uint256 end)
        private
        pure
        returns (bool isPqc, uint256 sigStart, uint256 sigEnd)
    {
        bool typeMatches;
        uint256 valueStart;
        uint256 valueEnd;
        uint256 pos = start;

        while (pos < end) {
            uint256 key;
            (key, pos) = _varint(body, pos);
            if (key & 7 != 2) revert MalformedTx();
            uint256 l;
            (l, pos) = _varint(body, pos);
            if (l > end - pos) revert MalformedTx();
            uint256 num = key >> 3;
            if (num == 1) {
                typeMatches = keccak256(body[pos:pos + l]) == PQC_EXT_TYPE_HASH;
            } else if (num == 2) {
                valueStart = pos;
                valueEnd = pos + l;
            }
            pos += l;
        }
        if (pos != end) revert MalformedTx();
        if (!typeMatches) return (false, 0, 0);

        // PQCHybridSignature { uint32 algorithm_id = 1; bytes pqc_signature = 2; bytes pqc_public_key = 3; }
        uint256 algorithmId;
        pos = valueStart;
        while (pos < valueEnd) {
            uint256 key;
            (key, pos) = _varint(body, pos);
            uint256 num = key >> 3;
            uint256 wire = key & 7;
            if (wire == 0) {
                uint256 v;
                (v, pos) = _varint(body, pos);
                if (num == 1) algorithmId = v;
            } else if (wire == 2) {
                uint256 l;
                (l, pos) = _varint(body, pos);
                if (l > valueEnd - pos) revert MalformedTx();
                if (num == 2) {
                    sigStart = pos;
                    sigEnd = pos + l;
                }
                pos += l;
            } else {
                revert MalformedTx();
            }
        }
        if (pos != valueEnd) revert MalformedTx();
        if (algorithmId != ALG_ML_DSA_87) revert UnsupportedPqcAlgorithm(algorithmId);
        if (sigEnd == sigStart) revert MissingPqcSignature();
        if (sigEnd - sigStart != ML_DSA_87_SIGNATURE_BYTES) revert UnexpectedPqcSignatureLength(sigEnd - sigStart);
        return (true, sigStart, sigEnd);
    }

    /// Protobuf base-128 varint, at most 10 bytes.
    function _varint(bytes calldata data, uint256 pos) private pure returns (uint256 value, uint256 next) {
        uint256 shift;
        for (uint256 i; i < 10; ++i) {
            if (pos >= data.length) revert MalformedTx();
            uint8 b = uint8(data[pos++]);
            value |= uint256(b & 0x7f) << shift;
            if (b & 0x80 == 0) return (value, pos);
            shift += 7;
        }
        revert MalformedTx();
    }

    function _encodeVarint(uint256 value) private pure returns (bytes memory out) {
        bytes memory buf = new bytes(10);
        uint256 n;
        while (value >= 0x80) {
            buf[n++] = bytes1(uint8(value & 0x7f) | 0x80);
            value >>= 7;
        }
        buf[n++] = bytes1(uint8(value));
        out = new bytes(n);
        for (uint256 i; i < n; ++i) out[i] = buf[i];
    }
}


// File contracts/IQoreGuard.sol

// Original license: SPDX_License_Identifier: MIT
pragma solidity ^0.8.28;

/// @title IQoreGuard
/// @notice The on-chain half of QoreGuard: an AI agent may spend from its
/// owner's QoreChain account only through `pay`, and only when
///   1. the chain's x/abstractaccount session key allows it (per-payment and
///      daily caps, expiry, allowed contract + selector; enforced by QoreChain
///      itself before this contract runs), and
///   2. the owner's payee policy allows it. The owner sets the policy with an
///      ML-DSA-87 (FIPS 204) signature made in the QoreX wallet: a native
///      transaction whose memo commits to the policy, verified here with the
///      pqcKeyStatus (0x...0a02) and pqcVerify (0x...0a01) precompiles, and
///   3. the agent's own ML-DSA-87 key signed the exact payment intent
///      (QoreSign message format, verified here with pqcVerify).
/// A forged classical (ed25519) session-key signature alone can move nothing.
interface IQoreGuard {
    /// One allowed payee and how much the agent may pay it per UTC day (wei).
    struct PayeeRule {
        address payee;
        uint128 dailyCap;
        string label; // 1..32 bytes, shown in the dashboard
    }

    /// What the agent signs to pay. `owner` must be the caller (the account
    /// the session key spends from), `amount` must equal msg.value.
    struct PaymentIntent {
        address owner;
        address agent; // the agent's hybrid identity account (ML-DSA-87 registered)
        address payee;
        uint256 amount; // wei (aqor); 1 uqor = 1e12 wei
        bytes32 ref; // invoice / order reference chosen by the payee (may be zero)
        uint64 deadline; // unix seconds; refused after it
        uint64 salt; // makes every intent unique
        string purpose; // 1..140 bytes, why the agent pays
    }

    /// An authenticated message from the agent to its owner.
    struct Note {
        address owner;
        address agent;
        uint64 salt;
        string text; // 1..280 bytes
    }

    struct Policy {
        uint64 version; // 0 = never set; increases by one with every setPolicy
        uint64 validUntil; // unix seconds; the agent may not pay after it
        uint64 updatedAt;
        bytes32 nativeTx; // sha256 of the owner's signed native transaction
    }

    struct Payment {
        bytes32 intentId;
        address agent;
        address payee;
        uint256 amount;
        bytes32 ref;
        uint64 at;
        string purpose;
    }

    struct NoteRecord {
        bytes32 noteId;
        address agent;
        uint64 at;
        string text;
    }

    event PolicySet(
        address indexed owner,
        address indexed agent,
        uint64 indexed version,
        uint64 validUntil,
        PayeeRule[] payees,
        bytes32 nativeTx,
        bytes32 ownerKeyHash
    );
    event Paid(
        address indexed owner,
        address indexed payee,
        bytes32 indexed intentId,
        address agent,
        uint256 amount,
        bytes32 ref,
        string purpose,
        bytes32 agentSigHash
    );
    event NotePosted(address indexed owner, address indexed agent, bytes32 indexed noteId, string text, bytes32 agentSigHash);

    /// "qorechain-diana" on testnet; part of every signed message.
    function nativeChainId() external view returns (string memory);

    // ---- owner policy (ML-DSA-87 via a QoreX-signed native transaction) ----

    /// keccak256 the owner's memo commits to: memo = "qoreguard:v1:policy:0x" + hex(digest).
    function policyDigest(address owner, address agent, uint64 version, uint64 validUntil, PayeeRule[] calldata payees)
        external
        view
        returns (bytes32);

    /// The memo the owner must sign for this policy (convenience for clients).
    function policyMemo(address owner, address agent, uint64 validUntil, PayeeRule[] calldata payees)
        external
        view
        returns (string memory);

    /// Anyone may submit; authority comes from the owner's ML-DSA-87 signature.
    /// `body`, `authInfo`, `classicalSig` are the TxRaw fields of the owner's
    /// native transaction. Replaces the (owner, agent) policy wholesale; an
    /// empty `payees` list freezes the agent.
    function setPolicy(
        address owner,
        address agent,
        uint64 validUntil,
        PayeeRule[] calldata payees,
        bytes calldata body,
        bytes calldata authInfo,
        bytes calldata classicalSig
    ) external;

    // ---- agent actions (called by the owner's account via MsgExecuteEVM) ----

    function intentId(PaymentIntent calldata p) external view returns (bytes32);

    /// The QoreSign `data` the agent signs: "qoreguard:pay:v1:0x" + hex(intentId).
    /// The ML-DSA-87 key signs "qorechain-msg-v1|" + nativeChainId + "|" + data.
    function intentMessage(PaymentIntent calldata p) external view returns (string memory);

    function pay(PaymentIntent calldata p, bytes calldata agentSig) external payable;

    function noteId(Note calldata n) external view returns (bytes32);

    /// "qoreguard:note:v1:0x" + hex(noteId), signed like intentMessage.
    function noteMessage(Note calldata n) external view returns (string memory);

    function postNote(Note calldata n, bytes calldata agentSig) external;

    // ---- reads for the dashboard, the MCP server and merchants ----

    function policyOf(address owner, address agent) external view returns (Policy memory);

    /// The current payees and what each has received from this agent today (UTC).
    function payeesOf(address owner, address agent)
        external
        view
        returns (PayeeRule[] memory payees, uint256[] memory spentToday);

    /// Agents that ever had a policy for this owner, in order of first policy.
    function agentsOf(address owner) external view returns (address[] memory);

    function paymentCount(address owner) external view returns (uint256);

    /// Newest first.
    function recentPayments(address owner, uint256 offset, uint256 limit) external view returns (Payment[] memory);

    function noteCount(address owner) external view returns (uint256);

    /// Newest first.
    function recentNotes(address owner, uint256 offset, uint256 limit) external view returns (NoteRecord[] memory);

    function intentUsed(bytes32 id) external view returns (bool);

    /// For merchants: the intent that paid `ref` to `payee` (zero if none).
    function paymentForRef(address payee, bytes32 ref) external view returns (bytes32 intentId, uint256 amount, address owner);

    function stats() external view returns (uint256 owners, uint256 payments, uint256 volume, uint256 notes);
}


// File contracts/QoreGuard.sol

// Original license: SPDX_License_Identifier: MIT
pragma solidity ^0.8.28;


/// QoreChain PQC precompiles (active on the qorechain-diana testnet).
interface IQorePQC {
    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external
        view
        returns (bool valid);

    function pqcKeyStatus(address account)
        external
        view
        returns (bool registered, uint8 algorithmId, bytes memory pubkey);
}

/// @title QoreGuard: a wallet an AI agent can use but cannot abuse
/// @notice Holds no funds. The owner's account calls `pay` (through
///         QoreChain's MsgExecuteEVM, authorised by the agent's chain session
///         key) with the exact amount as msg.value, and the contract forwards
///         it to the payee only when:
///
///         - the owner's payee policy allows it. The owner sets the policy with
///           an ML-DSA-87 signature: a QoreX-signed native transaction whose
///           memo is `qoreguard:v1:policy:0x<policyDigest>`, relayed by anyone
///           to `setPolicy`. The contract rebuilds the bytes the owner's key
///           signed (`HybridTx`), reads the owner's registered key from the
///           `pqcKeyStatus` precompile and checks the signature with
///           `pqcVerify`. The digest binds this chain, this contract, the
///           owner, the agent, the policy version, the expiry and every payee
///           rule, so a relayer can deliver a policy but never change it.
///         - the agent's own registered ML-DSA-87 key signed the exact payment
///           intent, in the QoreSign message format:
///             "qorechain-msg-v1|" + nativeChainId + "|" + intentMessage(p)
///
///         Spending is capped per UTC day and per (owner, agent, payee). Every
///         intent, note and native transaction authorises exactly one action.
///
///         There is no admin, no upgrade path, no receive or fallback: nothing
///         can change these rules after deployment.
contract QoreGuard is IQoreGuard {
    // ───────────────────────────── Types ─────────────────────────────

    /// Storage layout of a payment (one slot smaller than `Payment`).
    struct PaymentRecord {
        bytes32 intentId;
        bytes32 ref;
        address agent;
        uint64 at;
        address payee;
        uint256 amount;
        string purpose;
    }

    /// Marks an intent as used and points at its payment. `owner` is never
    /// zero for a used intent (it is the caller of `pay`).
    struct IntentRecord {
        address owner;
        uint64 index;
    }

    /// What one agent paid one payee on one UTC day. A new day overwrites the
    /// slot, so the counter needs no reset and no storage grows per day.
    struct DaySpend {
        uint64 day;
        uint128 amount;
    }

    // ─────────────────────────── Constants ───────────────────────────

    address public constant PQC_VERIFY = 0x0000000000000000000000000000000000000a01;
    address public constant PQC_KEY_STATUS = 0x0000000000000000000000000000000000000a02;
    uint8 public constant ALG_ML_DSA_87 = 1;
    /// FIPS 204: every ML-DSA-87 public key is exactly this long.
    uint256 public constant ML_DSA_87_PUBLIC_KEY_BYTES = 2592;
    /// FIPS 204: every ML-DSA-87 signature is exactly this long.
    uint256 public constant ML_DSA_87_SIGNATURE_BYTES = 4627;

    /// Bounds the payee loops: at most 16 * 15 / 2 = 120 duplicate checks.
    uint256 public constant MAX_PAYEES = 16;
    uint256 public constant MAX_LABEL_BYTES = 32;
    uint256 public constant MAX_PURPOSE_BYTES = 140;
    uint256 public constant MAX_NOTE_BYTES = 280;
    /// Largest page `recentPayments` and `recentNotes` return.
    uint256 public constant MAX_PAGE = 50;
    uint256 public constant MAX_CHAIN_ID_BYTES = 48;

    /// Domain tags of the three hashes. Each string documents the field order
    /// of the `abi.encode` it starts (this is not EIP-712: nothing is signed
    /// with an Ethereum key).
    bytes32 public constant POLICY_TYPEHASH = keccak256(
        "QoreGuardPolicy(uint256 chainId,address guard,address owner,address agent,uint64 version,uint64 validUntil,bytes32 payeesHash)"
    );
    bytes32 public constant INTENT_TYPEHASH = keccak256(
        "QoreGuardPaymentIntent(uint256 chainId,address guard,address owner,address agent,address payee,uint256 amount,bytes32 ref,uint64 deadline,uint64 salt,bytes32 purposeHash)"
    );
    bytes32 public constant NOTE_TYPEHASH = keccak256(
        "QoreGuardNote(uint256 chainId,address guard,address owner,address agent,uint64 salt,bytes32 textHash)"
    );

    /// QoreSign message domain (`MESSAGE_PQ_DOMAIN` of the qoresign library).
    bytes private constant MESSAGE_DOMAIN = "qorechain-msg-v1|";
    bytes private constant POLICY_MEMO_PREFIX = "qoreguard:v1:policy:";
    bytes private constant PAY_PREFIX = "qoreguard:pay:v1:";
    bytes private constant NOTE_PREFIX = "qoreguard:note:v1:";

    uint256 private constant _UNLOCKED = 1;
    uint256 private constant _LOCKED = 2;

    // ──────────────────────────── Storage ────────────────────────────

    /// @inheritdoc IQoreGuard
    string public nativeChainId;

    /// Each native transaction can authorise exactly one policy.
    mapping(bytes32 nativeTx => bool) public nativeTxUsed;
    /// Each note id can be posted once.
    mapping(bytes32 noteId => bool) public noteUsed;

    mapping(address owner => mapping(address agent => Policy)) private _policies;
    /// Payee rules are stored per policy version, so a new version starts
    /// from an empty set: nothing of an older version stays allowed.
    mapping(address owner => mapping(address agent => mapping(uint64 version => PayeeRule[]))) private _payees;
    mapping(address owner => mapping(address agent => mapping(uint64 version => mapping(address payee => uint128))))
        private _caps;
    /// Not versioned on purpose: re-signing a policy during the day does not
    /// reset what the agent already paid that payee today.
    mapping(address owner => mapping(address agent => mapping(address payee => DaySpend))) private _spent;

    mapping(address owner => address[]) private _agents;
    mapping(address owner => PaymentRecord[]) private _payments;
    mapping(address owner => NoteRecord[]) private _notes;
    mapping(bytes32 intentId => IntentRecord) private _intents;
    mapping(address payee => mapping(bytes32 ref => bytes32 intentId)) private _refPaidBy;

    uint256 private _ownerTotal;
    uint256 private _paymentTotal;
    uint256 private _noteTotal;
    uint256 private _volume;

    uint256 private _lock;

    // ──────────────────────────── Errors ─────────────────────────────

    error InvalidNativeChainId();
    error ReentrantCall();

    // setPolicy
    error ZeroOwner();
    error ZeroAgent();
    error AgentIsOwner(address agent);
    error ValidUntilInPast(uint64 validUntil);
    error TooManyPayees(uint256 count);
    error ZeroPayee(uint256 index);
    error PayeeIsOwner(uint256 index);
    error PayeeIsGuard(uint256 index);
    error DuplicatePayee(address payee);
    error ZeroDailyCap(address payee);
    error BadLabelLength(address payee, uint256 length);
    error NativeTxAlreadyUsed(bytes32 nativeTx);
    error WrongMemo(bytes memo, bytes expected);

    // pay and postNote
    error CallerNotOwner(address caller, address owner);
    error NoPolicy(address owner, address agent);
    error PolicyExpired(address owner, address agent, uint64 validUntil);
    error ZeroAmount();
    error ValueMismatch(uint256 amount, uint256 value);
    error IntentExpired(uint64 deadline);
    error BadPurposeLength(uint256 length);
    error PayeeNotAllowed(address owner, address agent, address payee);
    error DailyCapExceeded(address payee, uint256 spentToday, uint256 amount, uint256 dailyCap);
    error IntentAlreadyUsed(bytes32 intentId);
    error RefAlreadyPaid(address payee, bytes32 ref, bytes32 intentId);
    error TransferFailed(address payee, uint256 amount);
    error BadNoteLength(uint256 length);
    error NoteAlreadyPosted(bytes32 noteId);

    // signatures and precompiles
    error InvalidSignatureLength(uint256 length);
    error PqcKeyNotRegistered(address account);
    error UnsupportedKeyAlgorithm(address account, uint8 algorithmId);
    error UnexpectedPqcKey(address account, uint256 length);
    error InvalidPqcSignature(address account);
    error PqcPrecompileUnavailable();

    // ─────────────────────────── Modifiers ───────────────────────────

    /// One state-changing call at a time: a payee receiving value cannot call
    /// back into `pay`, `postNote` or `setPolicy`.
    modifier nonReentrant() {
        if (_lock != _UNLOCKED) revert ReentrantCall();
        _lock = _LOCKED;
        _;
        _lock = _UNLOCKED;
    }

    /// @param nativeChainId_ The QoreChain native chain id every signature is
    ///        bound to ("qorechain-diana" on testnet). Letters, digits, ".",
    ///        "_" and "-" only, like QoreSign requires: "|" separates the
    ///        fields of a signed message and must never appear in it.
    constructor(string memory nativeChainId_) {
        _checkChainId(bytes(nativeChainId_));
        nativeChainId = nativeChainId_;
        _lock = _UNLOCKED;
    }

    // ───────────────────────── Owner policy ──────────────────────────

    /// @inheritdoc IQoreGuard
    function policyDigest(address owner, address agent, uint64 version, uint64 validUntil, PayeeRule[] calldata payees)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(
                POLICY_TYPEHASH,
                block.chainid,
                address(this),
                owner,
                agent,
                version,
                validUntil,
                keccak256(abi.encode(payees))
            )
        );
    }

    /// @inheritdoc IQoreGuard
    /// @dev Uses the next version (current + 1): the memo is only valid until
    ///      another policy for this (owner, agent) lands.
    function policyMemo(address owner, address agent, uint64 validUntil, PayeeRule[] calldata payees)
        external
        view
        returns (string memory)
    {
        uint64 version = _policies[owner][agent].version + 1;
        return string(_withHex(POLICY_MEMO_PREFIX, policyDigest(owner, agent, version, validUntil, payees)));
    }

    /// @inheritdoc IQoreGuard
    /// @dev Enforces: owner and agent nonzero and distinct; validUntil in the
    ///      future; at most MAX_PAYEES payees, each nonzero, not the owner, not
    ///      this contract, not repeated, with dailyCap > 0 and a 1..32 byte
    ///      label; the native transaction unused, its memo equal to
    ///      `policyMemo(...)`, and its ML-DSA-87 signature valid under the
    ///      owner's registered key. `msg.sender` is irrelevant.
    function setPolicy(
        address owner,
        address agent,
        uint64 validUntil,
        PayeeRule[] calldata payees,
        bytes calldata body,
        bytes calldata authInfo,
        bytes calldata classicalSig
    ) external nonReentrant {
        _checkPolicy(owner, agent, validUntil, payees);

        Policy storage pol = _policies[owner][agent];
        uint64 version = pol.version + 1;
        bytes32 digest = policyDigest(owner, agent, version, validUntil, payees);
        (bytes32 nativeTx, bytes memory pubkey) = _authenticateOwner(owner, digest, body, authInfo, classicalSig);

        if (version == 1) {
            address[] storage agents = _agents[owner];
            if (agents.length == 0) ++_ownerTotal;
            agents.push(agent);
        }
        pol.version = version;
        pol.validUntil = validUntil;
        pol.updatedAt = uint64(block.timestamp);
        pol.nativeTx = nativeTx;

        PayeeRule[] storage list = _payees[owner][agent][version];
        mapping(address => uint128) storage caps = _caps[owner][agent][version];
        for (uint256 i; i < payees.length; ++i) {
            PayeeRule calldata r = payees[i];
            PayeeRule storage s = list.push();
            s.payee = r.payee;
            s.dailyCap = r.dailyCap;
            s.label = r.label;
            caps[r.payee] = r.dailyCap;
        }

        emit PolicySet(owner, agent, version, validUntil, payees, nativeTx, keccak256(pubkey));
    }

    // ───────────────────────── Agent actions ─────────────────────────

    /// @inheritdoc IQoreGuard
    function intentId(PaymentIntent calldata p) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                INTENT_TYPEHASH,
                block.chainid,
                address(this),
                p.owner,
                p.agent,
                p.payee,
                p.amount,
                p.ref,
                p.deadline,
                p.salt,
                keccak256(bytes(p.purpose))
            )
        );
    }

    /// @inheritdoc IQoreGuard
    function intentMessage(PaymentIntent calldata p) external view returns (string memory) {
        return string(_withHex(PAY_PREFIX, intentId(p)));
    }

    /// @inheritdoc IQoreGuard
    /// @dev Enforces, in this order: p.owner == msg.sender; amount > 0 and
    ///      == msg.value; deadline not passed; purpose 1..140 bytes; a policy
    ///      for (owner, agent) that has not expired; payee in its current
    ///      version; today's spend + amount <= dailyCap; intent unused; ref
    ///      (when nonzero) not yet paid to this payee; a 4627-byte signature
    ///      valid under the agent's registered ML-DSA-87 key. All state is
    ///      written before the value is forwarded with `call`.
    function pay(PaymentIntent calldata p, bytes calldata agentSig) external payable nonReentrant {
        if (p.owner != msg.sender) revert CallerNotOwner(msg.sender, p.owner);
        if (p.amount == 0) revert ZeroAmount();
        if (p.amount != msg.value) revert ValueMismatch(p.amount, msg.value);
        if (block.timestamp > p.deadline) revert IntentExpired(p.deadline);
        uint256 purposeLength = bytes(p.purpose).length;
        if (purposeLength == 0 || purposeLength > MAX_PURPOSE_BYTES) revert BadPurposeLength(purposeLength);

        Policy storage pol = _policies[p.owner][p.agent];
        uint64 version = pol.version;
        if (version == 0) revert NoPolicy(p.owner, p.agent);
        if (block.timestamp > pol.validUntil) revert PolicyExpired(p.owner, p.agent, pol.validUntil);
        uint128 cap = _caps[p.owner][p.agent][version][p.payee];
        if (cap == 0) revert PayeeNotAllowed(p.owner, p.agent, p.payee);

        uint64 today = uint64(block.timestamp / 1 days);
        DaySpend storage spend = _spent[p.owner][p.agent][p.payee];
        uint256 spent = spend.day == today ? spend.amount : 0;
        // Compare with what is left instead of adding: nothing can overflow,
        // and a cap lowered below today's spend simply leaves nothing.
        if (spent >= cap || p.amount > cap - spent) revert DailyCapExceeded(p.payee, spent, p.amount, cap);

        bytes32 id = intentId(p);
        if (_intents[id].owner != address(0)) revert IntentAlreadyUsed(id);
        if (p.ref != bytes32(0)) {
            bytes32 prior = _refPaidBy[p.payee][p.ref];
            if (prior != bytes32(0)) revert RefAlreadyPaid(p.payee, p.ref, prior);
        }

        _verifyAgent(p.agent, _withHex(PAY_PREFIX, id), agentSig);

        // Effects.
        spend.day = today;
        spend.amount = uint128(spent + p.amount); // <= cap, a uint128
        PaymentRecord[] storage list = _payments[p.owner];
        _intents[id] = IntentRecord({owner: p.owner, index: uint64(list.length)});
        if (p.ref != bytes32(0)) _refPaidBy[p.payee][p.ref] = id;
        PaymentRecord storage r = list.push();
        r.intentId = id;
        r.ref = p.ref;
        r.agent = p.agent;
        r.at = uint64(block.timestamp);
        r.payee = p.payee;
        r.amount = p.amount;
        r.purpose = p.purpose;
        ++_paymentTotal;
        _volume += p.amount;

        emit Paid(p.owner, p.payee, id, p.agent, p.amount, p.ref, p.purpose, keccak256(agentSig));

        // Interaction. No return data is copied, so a payee cannot make the
        // caller pay for a huge return buffer.
        address payee = p.payee;
        uint256 amount = p.amount;
        bool ok;
        assembly ("memory-safe") {
            ok := call(gas(), payee, amount, 0, 0, 0, 0)
        }
        if (!ok) revert TransferFailed(payee, amount);
    }

    /// @inheritdoc IQoreGuard
    function noteId(Note calldata n) public view returns (bytes32) {
        return keccak256(
            abi.encode(NOTE_TYPEHASH, block.chainid, address(this), n.owner, n.agent, n.salt, keccak256(bytes(n.text)))
        );
    }

    /// @inheritdoc IQoreGuard
    function noteMessage(Note calldata n) external view returns (string memory) {
        return string(_withHex(NOTE_PREFIX, noteId(n)));
    }

    /// @inheritdoc IQoreGuard
    /// @dev Enforces: n.owner == msg.sender; the agent has (or had) a policy
    ///      from this owner, expired or frozen ones included, so an agent can
    ///      still report after its policy ends; text 1..280 bytes; note id
    ///      unused; a 4627-byte signature valid under the agent's key.
    function postNote(Note calldata n, bytes calldata agentSig) external nonReentrant {
        if (n.owner != msg.sender) revert CallerNotOwner(msg.sender, n.owner);
        if (_policies[n.owner][n.agent].version == 0) revert NoPolicy(n.owner, n.agent);
        uint256 length = bytes(n.text).length;
        if (length == 0 || length > MAX_NOTE_BYTES) revert BadNoteLength(length);
        bytes32 id = noteId(n);
        if (noteUsed[id]) revert NoteAlreadyPosted(id);

        _verifyAgent(n.agent, _withHex(NOTE_PREFIX, id), agentSig);

        noteUsed[id] = true;
        _notes[n.owner].push(NoteRecord({noteId: id, agent: n.agent, at: uint64(block.timestamp), text: n.text}));
        ++_noteTotal;
        emit NotePosted(n.owner, n.agent, id, n.text, keccak256(agentSig));
    }

    // ──────────────────────────── Views ──────────────────────────────

    /// @notice Check an owner's native transaction without recording anything:
    ///         its memo, its hash, whether it was already used here, and
    ///         whether `account`'s registered ML-DSA-87 key signed it. Lets a
    ///         relayer pre-flight `setPolicy` and anyone re-run the check live.
    /// @return memo     The transaction memo (compare with `policyMemo`).
    /// @return nativeTx sha256 of the TxRaw, as explorers show it.
    /// @return used     Whether the transaction already authorised a policy.
    /// @return valid    Whether `account` has a registered ML-DSA-87 key and
    ///                  it signed the transaction.
    function checkProof(address account, bytes calldata body, bytes calldata authInfo, bytes calldata classicalSig)
        external
        view
        returns (bytes memory memo, bytes32 nativeTx, bool used, bool valid)
    {
        HybridTx.Parsed memory p = HybridTx.parse(body, authInfo, classicalSig, bytes(nativeChainId));
        memo = body[p.memoStart:p.memoEnd];
        nativeTx = p.txHash;
        used = nativeTxUsed[nativeTx];
        (bool registered, uint8 algorithmId, bytes memory pubkey) = _keyStatus(account);
        if (registered && algorithmId == ALG_ML_DSA_87 && pubkey.length == ML_DSA_87_PUBLIC_KEY_BYTES) {
            valid = _pqcVerify(pubkey, body[p.sigStart:p.sigEnd], p.signBytes);
        }
    }

    /// @inheritdoc IQoreGuard
    function policyOf(address owner, address agent) external view returns (Policy memory) {
        return _policies[owner][agent];
    }

    /// @inheritdoc IQoreGuard
    /// @dev Empty when no policy was ever set. Expired policies still list
    ///      their payees; check `policyOf(...).validUntil`.
    function payeesOf(address owner, address agent)
        external
        view
        returns (PayeeRule[] memory payees, uint256[] memory spentToday)
    {
        payees = _payees[owner][agent][_policies[owner][agent].version];
        spentToday = new uint256[](payees.length);
        uint64 today = uint64(block.timestamp / 1 days);
        for (uint256 i; i < payees.length; ++i) {
            DaySpend storage s = _spent[owner][agent][payees[i].payee];
            if (s.day == today) spentToday[i] = s.amount;
        }
    }

    /// @inheritdoc IQoreGuard
    function agentsOf(address owner) external view returns (address[] memory) {
        return _agents[owner];
    }

    /// @inheritdoc IQoreGuard
    function paymentCount(address owner) external view returns (uint256) {
        return _payments[owner].length;
    }

    /// @inheritdoc IQoreGuard
    /// @dev `offset` counts from the newest payment; at most MAX_PAGE results.
    function recentPayments(address owner, uint256 offset, uint256 limit) external view returns (Payment[] memory out) {
        PaymentRecord[] storage all = _payments[owner];
        uint256 total = all.length;
        uint256 n = _pageSize(total, offset, limit);
        out = new Payment[](n);
        for (uint256 i; i < n; ++i) {
            PaymentRecord storage r = all[total - 1 - offset - i];
            out[i] = Payment({
                intentId: r.intentId,
                agent: r.agent,
                payee: r.payee,
                amount: r.amount,
                ref: r.ref,
                at: r.at,
                purpose: r.purpose
            });
        }
    }

    /// @inheritdoc IQoreGuard
    function noteCount(address owner) external view returns (uint256) {
        return _notes[owner].length;
    }

    /// @inheritdoc IQoreGuard
    /// @dev `offset` counts from the newest note; at most MAX_PAGE results.
    function recentNotes(address owner, uint256 offset, uint256 limit) external view returns (NoteRecord[] memory out) {
        NoteRecord[] storage all = _notes[owner];
        uint256 total = all.length;
        uint256 n = _pageSize(total, offset, limit);
        out = new NoteRecord[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = all[total - 1 - offset - i];
        }
    }

    /// @inheritdoc IQoreGuard
    function intentUsed(bytes32 id) external view returns (bool) {
        return _intents[id].owner != address(0);
    }

    /// @inheritdoc IQoreGuard
    function paymentForRef(address payee, bytes32 ref) external view returns (bytes32, uint256, address) {
        bytes32 id = _refPaidBy[payee][ref];
        if (id == bytes32(0)) return (bytes32(0), 0, address(0));
        IntentRecord storage rec = _intents[id];
        return (id, _payments[rec.owner][rec.index].amount, rec.owner);
    }

    /// @inheritdoc IQoreGuard
    function stats() external view returns (uint256 owners, uint256 payments, uint256 volume, uint256 notes) {
        return (_ownerTotal, _paymentTotal, _volume, _noteTotal);
    }

    // ─────────────────────────── Internals ───────────────────────────

    function _checkPolicy(address owner, address agent, uint64 validUntil, PayeeRule[] calldata payees) private view {
        if (owner == address(0)) revert ZeroOwner();
        if (agent == address(0)) revert ZeroAgent();
        if (agent == owner) revert AgentIsOwner(agent);
        if (validUntil <= block.timestamp) revert ValidUntilInPast(validUntil);
        uint256 n = payees.length;
        if (n > MAX_PAYEES) revert TooManyPayees(n);
        for (uint256 i; i < n; ++i) {
            PayeeRule calldata r = payees[i];
            address payee = r.payee;
            if (payee == address(0)) revert ZeroPayee(i);
            if (payee == owner) revert PayeeIsOwner(i);
            if (payee == address(this)) revert PayeeIsGuard(i);
            for (uint256 j; j < i; ++j) {
                if (payees[j].payee == payee) revert DuplicatePayee(payee);
            }
            if (r.dailyCap == 0) revert ZeroDailyCap(payee);
            uint256 labelLength = bytes(r.label).length;
            if (labelLength == 0 || labelLength > MAX_LABEL_BYTES) revert BadLabelLength(payee, labelLength);
        }
    }

    /// Verify that `owner` signed the native transaction with its registered
    /// ML-DSA-87 key and that its memo commits to `digest`. Burns the
    /// transaction so it can never authorise anything again.
    function _authenticateOwner(
        address owner,
        bytes32 digest,
        bytes calldata body,
        bytes calldata authInfo,
        bytes calldata classicalSig
    ) private returns (bytes32 nativeTx, bytes memory pubkey) {
        HybridTx.Parsed memory p = HybridTx.parse(body, authInfo, classicalSig, bytes(nativeChainId));

        nativeTx = p.txHash;
        if (nativeTxUsed[nativeTx]) revert NativeTxAlreadyUsed(nativeTx);

        bytes calldata memo = body[p.memoStart:p.memoEnd];
        bytes memory expected = _withHex(POLICY_MEMO_PREFIX, digest);
        // Equal keccak256 digests mean equal bytes (collision resistance).
        if (keccak256(memo) != keccak256(expected)) revert WrongMemo(memo, expected);

        pubkey = _registeredKey(owner);
        if (!_pqcVerify(pubkey, body[p.sigStart:p.sigEnd], p.signBytes)) revert InvalidPqcSignature(owner);

        nativeTxUsed[nativeTx] = true;
    }

    /// Verify the agent's ML-DSA-87 signature over the QoreSign message bytes
    /// "qorechain-msg-v1|" + nativeChainId + "|" + data.
    function _verifyAgent(address agent, bytes memory data, bytes calldata signature) private view {
        if (signature.length != ML_DSA_87_SIGNATURE_BYTES) revert InvalidSignatureLength(signature.length);
        bytes memory pubkey = _registeredKey(agent);
        bytes memory message = bytes.concat(MESSAGE_DOMAIN, bytes(nativeChainId), "|", data);
        if (!_pqcVerify(pubkey, signature, message)) revert InvalidPqcSignature(agent);
    }

    /// The account's registered ML-DSA-87 public key, or a revert saying why
    /// there is none.
    function _registeredKey(address account) private view returns (bytes memory pubkey) {
        (bool registered, uint8 algorithmId, bytes memory key) = _keyStatus(account);
        if (!registered) revert PqcKeyNotRegistered(account);
        if (algorithmId != ALG_ML_DSA_87) revert UnsupportedKeyAlgorithm(account, algorithmId);
        if (key.length != ML_DSA_87_PUBLIC_KEY_BYTES) revert UnexpectedPqcKey(account, key.length);
        return key;
    }

    function _keyStatus(address account) private view returns (bool registered, uint8 algorithmId, bytes memory pubkey) {
        (bool ok, bytes memory ret) = PQC_KEY_STATUS.staticcall(abi.encodeCall(IQorePQC.pqcKeyStatus, (account)));
        // No code at the address answers ok with empty data: the precompile is off.
        if (!ok || ret.length < 96) revert PqcPrecompileUnavailable();
        (registered, algorithmId, pubkey) = abi.decode(ret, (bool, uint8, bytes));
    }

    function _pqcVerify(bytes memory pubkey, bytes calldata signature, bytes memory message)
        private
        view
        returns (bool)
    {
        (bool ok, bytes memory ret) =
            PQC_VERIFY.staticcall(abi.encodeCall(IQorePQC.pqcVerify, (pubkey, signature, message)));
        if (!ok) return false; // the precompile rejects malformed input by reverting
        // Exactly one ABI-encoded bool. abi.decode also reverts on any word
        // other than 0 or 1, so a misbehaving precompile can never read as valid.
        if (ret.length != 32) revert PqcPrecompileUnavailable();
        return abi.decode(ret, (bool));
    }

    /// How many items a page starting `offset` from the newest holds. Never
    /// computes offset + limit, so any caller input is safe.
    function _pageSize(uint256 total, uint256 offset, uint256 limit) private pure returns (uint256) {
        if (offset >= total) return 0;
        uint256 remaining = total - offset;
        if (limit > MAX_PAGE) limit = MAX_PAGE;
        return limit < remaining ? limit : remaining;
    }

    function _checkChainId(bytes memory id) private pure {
        uint256 n = id.length;
        if (n == 0 || n > MAX_CHAIN_ID_BYTES) revert InvalidNativeChainId();
        for (uint256 i; i < n; ++i) {
            bytes1 c = id[i];
            bool ok = (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c == "."
                || c == "_" || c == "-";
            if (!ok) revert InvalidNativeChainId();
        }
    }

    /// `prefix` + "0x" + 64 lowercase hex digits of `v`.
    function _withHex(bytes memory prefix, bytes32 v) private pure returns (bytes memory) {
        return bytes.concat(prefix, _toHex(v));
    }

    function _toHex(bytes32 v) private pure returns (bytes memory out) {
        bytes16 digits = "0123456789abcdef";
        out = new bytes(66);
        out[0] = "0";
        out[1] = "x";
        for (uint256 i; i < 32; ++i) {
            uint8 b = uint8(v[i]);
            out[2 + 2 * i] = digits[b >> 4];
            out[3 + 2 * i] = digits[b & 0x0f];
        }
    }
}

