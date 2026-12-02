// Sources flattened with hardhat v3.23.0 https://hardhat.org

// SPDX-License-Identifier: MIT

// File contracts/HybridTx.sol

// Original license: SPDX_License_Identifier: MIT
pragma solidity 0.8.28;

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
///
///         Every read is bounded by the end of the enclosing message and every
///         length is checked before it is used, so malformed input always
///         reverts with `MalformedTx` (or one of the PQC errors), never a Panic.
library HybridTx {
    /// @notice The bytes are not a well-formed protobuf TxBody / extension.
    error MalformedTx();
    /// @notice The transaction carries no ML-DSA-87 signature extension.
    error MissingPqcSignature();
    /// @notice The transaction carries more than one PQC signature extension.
    error DuplicatePqcSignature();
    /// @notice The PQC extension names an algorithm other than ML-DSA-87.
    /// @param algorithmId The algorithm id found.
    error UnsupportedPqcAlgorithm(uint256 algorithmId);
    /// @notice The PQC signature is not 4,627 bytes.
    /// @param length The length found.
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
        uint256 pos = 0;
        uint256 extStart = 0;
        uint256 extEnd = 0;
        bool found = false;

        while (pos < len) {
            uint256 fieldStart = pos;
            uint256 key = 0;
            (key, pos) = _varint(body, pos, len);
            uint256 num = key >> 3;
            uint256 wire = key & 7;

            if (wire == 2) {
                uint256 l = 0;
                (l, pos) = _varint(body, pos, len);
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
                (, pos) = _varint(body, pos, len);
            } else if (wire == 1) {
                pos = _skip(pos, 8, len);
            } else if (wire == 5) {
                pos = _skip(pos, 4, len);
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

    /// Reads one `extension_options` entry (a protobuf `Any`) in body[start:end].
    /// Returns whether it is the PQC hybrid signature and, if so, where its
    /// signature bytes are.
    function _readExtension(bytes calldata body, uint256 start, uint256 end)
        private
        pure
        returns (bool isPqc, uint256 sigStart, uint256 sigEnd)
    {
        bool typeMatches = false;
        uint256 valueStart = 0;
        uint256 valueEnd = 0;
        uint256 pos = start;

        while (pos < end) {
            uint256 key = 0;
            (key, pos) = _varint(body, pos, end);
            if (key & 7 != 2) revert MalformedTx();
            uint256 l = 0;
            (l, pos) = _varint(body, pos, end);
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
        uint256 algorithmId = 0;
        pos = valueStart;
        while (pos < valueEnd) {
            uint256 key = 0;
            (key, pos) = _varint(body, pos, valueEnd);
            uint256 num = key >> 3;
            uint256 wire = key & 7;
            if (wire == 0) {
                uint256 v = 0;
                (v, pos) = _varint(body, pos, valueEnd);
                if (num == 1) algorithmId = v;
            } else if (wire == 2) {
                uint256 l = 0;
                (l, pos) = _varint(body, pos, valueEnd);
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

    /// Protobuf base-128 varint of at most 10 bytes, read from data[pos:limit].
    /// `limit` is the end of the enclosing message (never past data.length),
    /// so a varint can never run into the bytes that follow its message.
    function _varint(bytes calldata data, uint256 pos, uint256 limit)
        private
        pure
        returns (uint256 value, uint256 next)
    {
        value = 0;
        uint256 shift = 0;
        for (uint256 i = 0; i < 10; ++i) {
            if (pos >= limit) revert MalformedTx();
            uint8 b = uint8(data[pos++]);
            value |= uint256(b & 0x7f) << shift;
            if (b & 0x80 == 0) return (value, pos);
            shift += 7;
        }
        revert MalformedTx();
    }

    /// pos + n, or MalformedTx when fewer than n bytes are left before `limit`.
    function _skip(uint256 pos, uint256 n, uint256 limit) private pure returns (uint256) {
        if (pos > limit || n > limit - pos) revert MalformedTx();
        return pos + n;
    }

    function _encodeVarint(uint256 value) private pure returns (bytes memory out) {
        bytes memory buf = new bytes(10);
        uint256 n = 0;
        while (value >= 0x80) {
            buf[n++] = bytes1(uint8(value & 0x7f) | 0x80);
            value >>= 7;
        }
        buf[n++] = bytes1(uint8(value));
        out = new bytes(n);
        for (uint256 i = 0; i < n; ++i) out[i] = buf[i];
    }
}


// File contracts/IPurser.sol

// Original license: SPDX_License_Identifier: MIT
pragma solidity 0.8.28;

/// @title IPurser
/// @notice The on-chain half of Purser: an AI agent may spend from its
/// owner's QoreChain account only through `pay`, and only when
///   1. the chain's x/abstractaccount session key allows it (per-payment and
///      daily caps, expiry, allowed contract + selector; enforced by QoreChain
///      itself before this contract runs), and
///   2. the owner's policy allows it. The owner sets the policy with an
///      ML-DSA-87 (FIPS 204) signature made in the QoreX wallet: a native
///      transaction whose memo commits to the policy, verified here with the
///      pqcKeyStatus (0x...0a02) and pqcVerify (0x...0a01) precompiles, and
///   3. the agent's own ML-DSA-87 key signed the exact payment intent
///      (QoreSign message format, verified here with pqcVerify).
/// A forged classical (ed25519) session-key signature alone can move nothing.
interface IPurser {
    /// One allowed payee and how much the agent may pay it per UTC day (wei).
    struct PayeeRule {
        address payee;
        uint128 dailyCap;
        string label; // 1..32 bytes, shown in the dashboard
    }

    /// The owner's limits for one agent, signed together with the payees.
    struct PolicyTerms {
        uint64 validUntil; // unix seconds; the agent may not pay after it
        uint64 relayBy; // unix seconds; setPolicy refuses the signed policy after it
        uint128 agentDailyCap; // wei per UTC day across all payees; 0 = only the payee caps
        uint128 budget; // wei in total under this policy version; 0 = no budget
        uint32 maxPaymentsPerDay; // payments per UTC day across all payees; 0 = no limit
        uint128 approvalAbove; // a payment above this needs an owner-approved request; 0 = never
    }

    /// What the agent asks the owner to approve before a large payment.
    struct ApprovalRequest {
        address owner;
        address agent;
        address payee;
        uint256 amount; // wei; the later intent must match exactly
        bytes32 ref;
        uint64 expiresAt; // unix seconds; at most 1 day after the request
        uint64 salt;
        string purpose; // 1..140 bytes; the later intent must match exactly
    }

    /// Lifecycle of an approval request (expiry is computed by clients from expiresAt).
    enum RequestStatus {
        None,
        Pending,
        Approved,
        Declined,
        Used
    }

    /// One approval request as listed by `recentRequests`.
    struct RequestView {
        bytes32 requestId;
        ApprovalRequest request;
        RequestStatus status;
        uint64 policyVersion;
        uint64 createdAt;
    }

    /// What the agent signs to pay. `owner` must be the caller (the account
    /// the session key spends from), `amount` must equal msg.value.
    struct PaymentIntent {
        address owner;
        address agent; // the agent's hybrid identity account (ML-DSA-87 registered)
        address payee;
        uint256 amount; // wei (aqor); 1 uqor = 1e12 wei
        bytes32 ref; // invoice / order reference chosen by the payee (may be zero)
        uint64 version; // the policy version the agent pays under
        uint64 deadline; // unix seconds; refused after it, and at most MAX_INTENT_TTL ahead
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

    /// The current policy of an (owner, agent) pair and what the agent spent under it.
    struct Policy {
        uint64 version; // 0 = never set; increases by one with every setPolicy
        uint64 validUntil; // unix seconds; the agent may not pay after it
        uint64 updatedAt; // block time of the last setPolicy
        uint64 relayBy; // the signed relay deadline of the current version
        bytes32 nativeTx; // sha256 of the relayed native transaction (information only)
        bytes32 digest; // the policy digest the owner's key signed
        uint128 agentDailyCap; // 0 = no limit across payees
        uint128 budget; // 0 = no budget
        uint128 budgetUsed; // paid under the current version
        uint128 agentSpentToday; // paid to all payees in the current UTC day
        uint32 maxPaymentsPerDay; // 0 = no limit
        uint32 agentPaymentsToday; // payments in the current UTC day
        uint128 approvalAbove; // 0 = no payment needs approval
    }

    /// A recorded payment.
    struct Payment {
        bytes32 intentId;
        address agent;
        address payee;
        uint256 amount;
        bytes32 ref;
        uint64 at;
        string purpose;
    }

    /// A recorded note.
    struct NoteRecord {
        bytes32 noteId;
        address agent;
        uint64 at;
        string text;
    }

    /// @notice A new policy version for (owner, agent) was set.
    /// @param owner        The owner whose ML-DSA-87 key signed the policy.
    /// @param agent        The agent the policy applies to.
    /// @param version      The new version (previous + 1).
    /// @param terms        The signed terms.
    /// @param payees       The signed payee rules.
    /// @param nativeTx     sha256 of the relayed TxRaw (information only).
    /// @param ownerKeyHash keccak256 of the owner's registered ML-DSA-87 key.
    /// @param digest       The policy digest the memo committed to.
    event PolicySet(
        address indexed owner,
        address indexed agent,
        uint64 indexed version,
        PolicyTerms terms,
        PayeeRule[] payees,
        bytes32 nativeTx,
        bytes32 ownerKeyHash,
        bytes32 digest
    );

    /// @notice The agent paid a payee from the owner's account.
    /// @param owner        The paying account.
    /// @param payee        The receiver.
    /// @param intentId     The id of the signed intent.
    /// @param agent        The agent that signed the intent.
    /// @param version      The policy version the payment was made under.
    /// @param amount       Wei forwarded.
    /// @param ref          The payee's invoice reference (may be zero).
    /// @param purpose      Why the agent paid.
    /// @param agentSigHash keccak256 of the agent's ML-DSA-87 signature.
    event Paid(
        address indexed owner,
        address indexed payee,
        bytes32 indexed intentId,
        address agent,
        uint64 version,
        uint256 amount,
        bytes32 ref,
        string purpose,
        bytes32 agentSigHash
    );

    /// @notice The agent asked its owner to approve a payment.
    /// @param owner     The owner asked.
    /// @param agent     The agent asking.
    /// @param requestId The request id.
    /// @param payee     The payee.
    /// @param amount    Wei.
    /// @param ref       The payee's invoice reference (may be zero).
    /// @param expiresAt When the request (and its approval) lapses.
    /// @param purpose   Why the agent wants to pay.
    event ApprovalRequested(
        address indexed owner,
        address indexed agent,
        bytes32 indexed requestId,
        address payee,
        uint256 amount,
        bytes32 ref,
        uint64 expiresAt,
        string purpose
    );

    /// @notice The owner approved a request with an ML-DSA-87-signed native transaction.
    /// @param owner     The owner.
    /// @param requestId The request id.
    /// @param nativeTx  sha256 of the relayed TxRaw (information only).
    event Approved(address indexed owner, bytes32 indexed requestId, bytes32 nativeTx);

    /// @notice The owner declined a request with an ML-DSA-87-signed native transaction.
    /// @param owner     The owner.
    /// @param requestId The request id.
    /// @param nativeTx  sha256 of the relayed TxRaw (information only).
    event Declined(address indexed owner, bytes32 indexed requestId, bytes32 nativeTx);

    /// @notice The agent posted a note to its owner.
    /// @param owner        The owner the note is for.
    /// @param agent        The agent that signed it.
    /// @param noteId       The note id.
    /// @param text         The note text.
    /// @param agentSigHash keccak256 of the agent's ML-DSA-87 signature.
    event NotePosted(address indexed owner, address indexed agent, bytes32 indexed noteId, string text, bytes32 agentSigHash);

    /// @notice The native chain id every signature is bound to ("qorechain-diana" on testnet).
    /// @return The native chain id.
    function nativeChainId() external view returns (string memory);

    // ---- owner policy (ML-DSA-87 via a QoreX-signed native transaction) ----

    /// @notice The keccak256 the owner's memo commits to:
    ///         memo = "purser:v1:policy:0x" + hex(digest).
    /// @param owner   The owner.
    /// @param agent   The agent.
    /// @param version The policy version the digest is for.
    /// @param terms   The policy terms.
    /// @param payees  The payee rules.
    /// @return digest The policy digest.
    function policyDigest(
        address owner,
        address agent,
        uint64 version,
        PolicyTerms calldata terms,
        PayeeRule[] calldata payees
    ) external view returns (bytes32 digest);

    /// @notice The memo the owner must sign for the next version of this policy.
    /// @param owner  The owner.
    /// @param agent  The agent.
    /// @param terms  The policy terms.
    /// @param payees The payee rules.
    /// @return memo The memo for the next version (current + 1).
    function policyMemo(address owner, address agent, PolicyTerms calldata terms, PayeeRule[] calldata payees)
        external
        view
        returns (string memory memo);

    /// @notice Set the next policy version for (owner, agent). Anyone may
    ///         submit; authority comes from the owner's ML-DSA-87 signature.
    ///         Replaces the policy wholesale; an empty `payees` list freezes the agent.
    /// @param owner        The owner.
    /// @param agent        The agent.
    /// @param terms        The signed terms (relayBy must not have passed).
    /// @param payees       The signed payee rules.
    /// @param body         TxRaw.body_bytes of the owner's native transaction.
    /// @param authInfo     TxRaw.auth_info_bytes.
    /// @param classicalSig TxRaw.signatures[0] (not verified here).
    function setPolicy(
        address owner,
        address agent,
        PolicyTerms calldata terms,
        PayeeRule[] calldata payees,
        bytes calldata body,
        bytes calldata authInfo,
        bytes calldata classicalSig
    ) external;

    // ---- agent actions (called by the owner's account via MsgExecuteEVM) ----

    /// @notice The id of a payment intent (what the agent's signature binds).
    /// @param p The intent.
    /// @return id The intent id.
    function intentId(PaymentIntent calldata p) external view returns (bytes32 id);

    /// @notice The QoreSign `data` the agent signs: "purser:pay:v1:0x" + hex(intentId).
    ///         The ML-DSA-87 key signs "qorechain-msg-v1|" + nativeChainId + "|" + data.
    /// @param p The intent.
    /// @return message The QoreSign data.
    function intentMessage(PaymentIntent calldata p) external view returns (string memory message);

    /// @notice Forward msg.value to the payee when the policy and the agent's signature allow it.
    /// @param p        The signed intent; p.owner must be msg.sender, p.amount must be msg.value.
    /// @param agentSig The agent's 4,627-byte ML-DSA-87 signature over intentMessage(p).
    function pay(PaymentIntent calldata p, bytes calldata agentSig) external payable;

    /// @notice The id of a note (what the agent's signature binds).
    /// @param n The note.
    /// @return id The note id.
    function noteId(Note calldata n) external view returns (bytes32 id);

    /// @notice "purser:note:v1:0x" + hex(noteId), signed like intentMessage.
    /// @param n The note.
    /// @return message The QoreSign data.
    function noteMessage(Note calldata n) external view returns (string memory message);

    /// @notice Record a note from the agent to its owner. Sent by the owner's
    ///         account or by the agent's own account.
    /// @param n        The note.
    /// @param agentSig The agent's 4,627-byte ML-DSA-87 signature over noteMessage(n).
    function postNote(Note calldata n, bytes calldata agentSig) external;

    // ---- approvals of large payments (agent asks, owner signs with ML-DSA-87) ----

    /// @notice The id of an approval request.
    /// @param r The request.
    /// @return id The request id.
    function requestId(ApprovalRequest calldata r) external view returns (bytes32 id);

    /// @notice "purser:request:v1:0x" + hex(requestId), signed by the agent like intentMessage.
    /// @param r The request.
    /// @return message The QoreSign data.
    function requestMessage(ApprovalRequest calldata r) external view returns (string memory message);

    /// @notice Record an agent's request for the owner to approve a payment.
    ///         Sent by the agent's own account or by the owner's account.
    /// @param r        The request.
    /// @param agentSig The agent's 4,627-byte ML-DSA-87 signature over requestMessage(r).
    function requestApproval(ApprovalRequest calldata r, bytes calldata agentSig) external;

    /// @notice The memo the owner signs to approve a request.
    /// @param id The request id.
    /// @return memo "purser:v1:approve:0x" + hex(id).
    function approveMemo(bytes32 id) external pure returns (string memory memo);

    /// @notice The memo the owner signs to decline a request.
    /// @param id The request id.
    /// @return memo "purser:v1:decline:0x" + hex(id).
    function declineMemo(bytes32 id) external pure returns (string memory memo);

    /// @notice Approve a pending request. Anyone may submit; authority comes
    ///         from the owner's ML-DSA-87 signature over a native transaction
    ///         whose memo is approveMemo(id).
    /// @param owner        The owner of the request.
    /// @param id           The request id.
    /// @param body         TxRaw.body_bytes of the owner's native transaction.
    /// @param authInfo     TxRaw.auth_info_bytes.
    /// @param classicalSig TxRaw.signatures[0] (not verified here).
    function approve(
        address owner,
        bytes32 id,
        bytes calldata body,
        bytes calldata authInfo,
        bytes calldata classicalSig
    ) external;

    /// @notice Decline a pending request, like approve with memo declineMemo(id).
    /// @param owner        The owner of the request.
    /// @param id           The request id.
    /// @param body         TxRaw.body_bytes of the owner's native transaction.
    /// @param authInfo     TxRaw.auth_info_bytes.
    /// @param classicalSig TxRaw.signatures[0] (not verified here).
    function decline(
        address owner,
        bytes32 id,
        bytes calldata body,
        bytes calldata authInfo,
        bytes calldata classicalSig
    ) external;

    /// @notice One approval request.
    /// @param id The request id.
    /// @return request       The request (all zero when unknown).
    /// @return status        Its status.
    /// @return policyVersion The policy version it was made under.
    /// @return createdAt     When it was recorded.
    function requestOf(bytes32 id)
        external
        view
        returns (ApprovalRequest memory request, RequestStatus status, uint64 policyVersion, uint64 createdAt);

    /// @notice How many approval requests the owner received.
    /// @param owner The owner.
    /// @return count The number of requests.
    function requestCount(address owner) external view returns (uint256 count);

    /// @notice The owner's approval requests, newest first.
    /// @param owner  The owner.
    /// @param offset How many of the newest to skip.
    /// @param limit  At most this many (capped at MAX_PAGE).
    /// @return page The requests with their ids and status.
    function recentRequests(address owner, uint256 offset, uint256 limit)
        external
        view
        returns (RequestView[] memory page);

    // ---- reads for the dashboard, the MCP server and merchants ----

    /// @notice The current policy of (owner, agent) and what the agent spent under it.
    /// @param owner The owner.
    /// @param agent The agent.
    /// @return policy The policy (version 0 when none was ever set).
    function policyOf(address owner, address agent) external view returns (Policy memory policy);

    /// @notice The current payees and what each has received from this agent today (UTC).
    /// @param owner The owner.
    /// @param agent The agent.
    /// @return payees     The payee rules of the current version.
    /// @return spentToday What each payee received from this agent today.
    function payeesOf(address owner, address agent)
        external
        view
        returns (PayeeRule[] memory payees, uint256[] memory spentToday);

    /// @notice Agents that ever had a policy for this owner, in order of first policy.
    /// @param owner The owner.
    /// @return agents The agents.
    function agentsOf(address owner) external view returns (address[] memory agents);

    /// @notice How many payments the owner's account made through this contract.
    /// @param owner The owner.
    /// @return count The number of payments.
    function paymentCount(address owner) external view returns (uint256 count);

    /// @notice The owner's payments, newest first.
    /// @param owner  The owner.
    /// @param offset How many of the newest to skip.
    /// @param limit  At most this many (capped at MAX_PAGE).
    /// @return page The payments.
    function recentPayments(address owner, uint256 offset, uint256 limit) external view returns (Payment[] memory page);

    /// @notice How many notes the owner received.
    /// @param owner The owner.
    /// @return count The number of notes.
    function noteCount(address owner) external view returns (uint256 count);

    /// @notice The owner's notes, newest first.
    /// @param owner  The owner.
    /// @param offset How many of the newest to skip.
    /// @param limit  At most this many (capped at MAX_PAGE).
    /// @return page The notes.
    function recentNotes(address owner, uint256 offset, uint256 limit) external view returns (NoteRecord[] memory page);

    /// @notice Whether an intent id already paid.
    /// @param id The intent id.
    /// @return used True once the intent paid.
    function intentUsed(bytes32 id) external view returns (bool used);

    /// @notice For merchants: the intent with which `owner` paid `ref` to `payee` (zero if none).
    /// @param payee The payee that issued the invoice.
    /// @param owner The paying account.
    /// @param ref   The invoice reference.
    /// @return paidIntent The intent id that paid it, or zero.
    /// @return amount     The amount paid, or zero.
    function paymentForRef(address payee, address owner, bytes32 ref)
        external
        view
        returns (bytes32 paidIntent, uint256 amount);

    /// @notice Totals since deployment.
    /// @return owners   Distinct owners that set a policy.
    /// @return payments Payments made.
    /// @return volume   Wei paid in total.
    /// @return notes    Notes posted.
    function stats() external view returns (uint256 owners, uint256 payments, uint256 volume, uint256 notes);
}


// File contracts/Purser.sol

// Original license: SPDX_License_Identifier: MIT
pragma solidity 0.8.28;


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

/// @title Purser: a post-quantum wallet for AI agents
/// @notice Holds no funds. The owner's account calls `pay` (through
///         QoreChain's MsgExecuteEVM, authorised by the agent's chain session
///         key) with the exact amount as msg.value, and the contract forwards
///         it to the payee only when:
///
///         - the owner's policy allows it. The owner sets the policy with an
///           ML-DSA-87 signature: a QoreX-signed native transaction whose
///           memo is `purser:v1:policy:0x<policyDigest>`, relayed by anyone
///           to `setPolicy` before the signed relay deadline. The contract
///           rebuilds the bytes the owner's key signed (`HybridTx`), reads the
///           owner's registered key from the `pqcKeyStatus` precompile and
///           checks the signature with `pqcVerify`. The digest binds this
///           chain, this contract, the owner, the agent, the policy version,
///           every term and every payee rule, so a relayer can deliver a
///           policy but never change it.
///         - the agent's own registered ML-DSA-87 key signed the exact payment
///           intent, in the QoreSign message format:
///             "qorechain-msg-v1|" + nativeChainId + "|" + intentMessage(p)
///         - above the owner's approval threshold, the owner approved that
///           exact payment with another ML-DSA-87-signed native transaction.
///
///         Spending is capped per payee per UTC day, per agent per UTC day
///         (amount and number of payments) and per policy version (budget).
///         Every intent, note, request and owner-signed transaction authorises
///         exactly one action.
///
///         There is no admin, no upgrade path, no receive or fallback: nothing
///         can change these rules after deployment.
contract Purser is IPurser {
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

    /// Storage layout of a policy (six slots). `budgetUsed` is reset by every
    /// new version. The agent's day counters (`day`, `spentToday`,
    /// `paymentsToday`, one slot with `maxPaymentsPerDay`) follow the
    /// `DaySpend` pattern and are not versioned, so re-signing a policy
    /// during the day does not reset what the agent already paid today.
    struct PolicyRecord {
        uint64 version;
        uint64 validUntil;
        uint64 updatedAt;
        uint64 relayBy;
        bytes32 nativeTx;
        bytes32 digest;
        uint128 agentDailyCap;
        uint128 budget;
        uint128 budgetUsed;
        uint128 approvalAbove;
        uint64 day;
        uint128 spentToday;
        uint32 paymentsToday;
        uint32 maxPaymentsPerDay;
    }

    /// An approval request and where it stands.
    struct RequestRecord {
        ApprovalRequest request;
        RequestStatus status;
        uint64 policyVersion;
        uint64 createdAt;
    }

    // ─────────────────────────── Constants ───────────────────────────

    /// @notice The pqcVerify precompile.
    address public constant PQC_VERIFY = address(0x0a01);
    /// @notice The pqcKeyStatus precompile.
    address public constant PQC_KEY_STATUS = address(0x0a02);
    /// @notice Algorithm id of ML-DSA-87 in the PQC module.
    uint8 public constant ALG_ML_DSA_87 = 1;
    /// @notice FIPS 204: every ML-DSA-87 public key is exactly this long.
    uint256 public constant ML_DSA_87_PUBLIC_KEY_BYTES = 2592;
    /// @notice FIPS 204: every ML-DSA-87 signature is exactly this long.
    uint256 public constant ML_DSA_87_SIGNATURE_BYTES = 4627;

    /// @notice Most payees per policy (bounds the duplicate check to 120 comparisons).
    uint256 public constant MAX_PAYEES = 16;
    /// @notice Longest payee label, in bytes.
    uint256 public constant MAX_LABEL_BYTES = 32;
    /// @notice Longest payment purpose, in bytes.
    uint256 public constant MAX_PURPOSE_BYTES = 140;
    /// @notice Longest note, in bytes.
    uint256 public constant MAX_NOTE_BYTES = 280;
    /// @notice Largest page the recent* views return.
    uint256 public constant MAX_PAGE = 50;
    /// @notice Longest native chain id, in bytes.
    uint256 public constant MAX_CHAIN_ID_BYTES = 48;
    /// @notice Furthest an intent's deadline may lie in the future when it is paid.
    uint256 public constant MAX_INTENT_TTL = 1 hours;
    /// @notice Furthest an approval request's expiry may lie in the future.
    uint256 public constant MAX_REQUEST_TTL = 1 days;

    /// @notice Domain tag of the policy digest. Each typehash string documents
    ///         the field order of the `abi.encode` it starts (this is not
    ///         EIP-712: nothing is signed with an Ethereum key).
    bytes32 public constant POLICY_TYPEHASH = keccak256(
        "PurserPolicy(uint256 chainId,address guard,address owner,address agent,uint64 version,uint64 validUntil,uint64 relayBy,uint128 agentDailyCap,uint128 budget,uint32 maxPaymentsPerDay,uint128 approvalAbove,bytes32 payeesHash)"
    );
    /// @notice Domain tag of the intent id.
    bytes32 public constant INTENT_TYPEHASH = keccak256(
        "PurserPaymentIntent(uint256 chainId,address guard,address owner,address agent,address payee,uint256 amount,bytes32 ref,uint64 version,uint64 deadline,uint64 salt,bytes32 purposeHash)"
    );
    /// @notice Domain tag of the note id.
    bytes32 public constant NOTE_TYPEHASH = keccak256(
        "PurserNote(uint256 chainId,address guard,address owner,address agent,uint64 salt,bytes32 textHash)"
    );
    /// @notice Domain tag of the approval request id.
    bytes32 public constant REQUEST_TYPEHASH = keccak256(
        "PurserApprovalRequest(uint256 chainId,address guard,address owner,address agent,address payee,uint256 amount,bytes32 ref,uint64 expiresAt,uint64 salt,bytes32 purposeHash)"
    );

    /// QoreSign message domain (`MESSAGE_PQ_DOMAIN` of the qoresign library).
    bytes private constant MESSAGE_DOMAIN = "qorechain-msg-v1|";
    bytes private constant POLICY_MEMO_PREFIX = "purser:v1:policy:";
    bytes private constant APPROVE_MEMO_PREFIX = "purser:v1:approve:";
    bytes private constant DECLINE_MEMO_PREFIX = "purser:v1:decline:";
    bytes private constant PAY_PREFIX = "purser:pay:v1:";
    bytes private constant NOTE_PREFIX = "purser:note:v1:";
    bytes private constant REQUEST_PREFIX = "purser:request:v1:";

    uint256 private constant _UNLOCKED = 1;
    uint256 private constant _LOCKED = 2;

    // ──────────────────────────── Storage ────────────────────────────

    /// @inheritdoc IPurser
    string public nativeChainId;

    /// @notice Owner proofs already used, keyed on keccak256 of the bytes the
    ///         owner's ML-DSA-87 key signed (the classical signature, and so
    ///         the transaction hash, can be varied by a relayer).
    mapping(bytes32 proofId => bool) public proofUsed;
    /// @notice Note ids already posted.
    mapping(bytes32 noteId => bool) public noteUsed;

    mapping(address owner => mapping(address agent => PolicyRecord)) private _policies;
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
    /// Invoice refs are per payer: two owners may pay the same ref.
    mapping(address payee => mapping(address owner => mapping(bytes32 ref => bytes32 intentId))) private _refPaidBy;

    mapping(bytes32 requestId => RequestRecord) private _requests;
    mapping(address owner => bytes32[]) private _requestIds;
    /// keccak256(owner, agent, payee, amount, ref, purposeHash) => the request
    /// approved last for exactly that payment.
    mapping(bytes32 paymentKey => bytes32 requestId) private _approvedFor;

    uint256 private _ownerTotal;
    uint256 private _paymentTotal;
    uint256 private _noteTotal;
    uint256 private _volume;

    uint256 private _lock;

    // ──────────────────────────── Errors ─────────────────────────────

    /// @notice The constructor's native chain id is empty, too long or has a forbidden character.
    error InvalidNativeChainId();
    /// @notice A state-changing call was made while another one is running.
    error ReentrantCall();

    // setPolicy
    /// @notice The policy names the zero address as owner.
    error ZeroOwner();
    /// @notice The policy names the zero address as agent.
    error ZeroAgent();
    /// @notice The agent is the owner.
    /// @param agent The agent.
    error AgentIsOwner(address agent);
    /// @notice The signed relay deadline has passed: the policy can no longer be switched on.
    /// @param relayBy The signed deadline.
    error ProofExpired(uint64 relayBy);
    /// @notice The policy expiry is not in the future.
    /// @param validUntil The signed expiry.
    error ValidUntilInPast(uint64 validUntil);
    /// @notice More than MAX_PAYEES payees.
    /// @param count The number of payees.
    error TooManyPayees(uint256 count);
    /// @notice A payee is the zero address.
    /// @param index Its position in the list.
    error ZeroPayee(uint256 index);
    /// @notice A payee is the owner.
    /// @param index Its position in the list.
    error PayeeIsOwner(uint256 index);
    /// @notice A payee is the agent.
    /// @param index Its position in the list.
    error PayeeIsAgent(uint256 index);
    /// @notice A payee is this contract.
    /// @param index Its position in the list.
    error PayeeIsGuard(uint256 index);
    /// @notice A payee appears twice.
    /// @param payee The repeated payee.
    error DuplicatePayee(address payee);
    /// @notice A payee has a zero daily cap.
    /// @param payee The payee.
    error ZeroDailyCap(address payee);
    /// @notice A payee label is empty or longer than MAX_LABEL_BYTES.
    /// @param payee  The payee.
    /// @param length The label length in bytes.
    error BadLabelLength(address payee, uint256 length);
    /// @notice The owner's signed bytes already authorised an action.
    /// @param proofId keccak256 of the signed bytes.
    error ProofAlreadyUsed(bytes32 proofId);
    /// @notice The owner's transaction memo is not the expected one.
    /// @param memo     The memo found.
    /// @param expected The memo expected.
    error WrongMemo(bytes memo, bytes expected);

    // pay, postNote and requestApproval
    /// @notice pay was not sent by the intent's owner.
    /// @param caller msg.sender.
    /// @param owner  The intent's owner.
    error CallerNotOwner(address caller, address owner);
    /// @notice postNote / requestApproval was sent by neither the owner nor the agent.
    /// @param caller msg.sender.
    /// @param owner  The owner named.
    /// @param agent  The agent named.
    error CallerNotOwnerOrAgent(address caller, address owner, address agent);
    /// @notice The agent never had a policy from this owner.
    /// @param owner The owner.
    /// @param agent The agent.
    error NoPolicy(address owner, address agent);
    /// @notice The policy has expired.
    /// @param owner      The owner.
    /// @param agent      The agent.
    /// @param validUntil The policy expiry.
    error PolicyExpired(address owner, address agent, uint64 validUntil);
    /// @notice The amount is zero.
    error ZeroAmount();
    /// @notice msg.value is not the signed amount.
    /// @param amount The signed amount.
    /// @param value  msg.value.
    error ValueMismatch(uint256 amount, uint256 value);
    /// @notice The intent's deadline has passed.
    /// @param deadline The signed deadline.
    error IntentExpired(uint64 deadline);
    /// @notice The intent's deadline is more than MAX_INTENT_TTL ahead.
    /// @param deadline The signed deadline.
    /// @param max      The latest deadline accepted now.
    error DeadlineTooFar(uint64 deadline, uint256 max);
    /// @notice The purpose is empty or longer than MAX_PURPOSE_BYTES.
    /// @param length The purpose length in bytes.
    error BadPurposeLength(uint256 length);
    /// @notice The intent was signed for another policy version.
    /// @param version        The signed version.
    /// @param currentVersion The current version.
    error StaleIntent(uint64 version, uint64 currentVersion);
    /// @notice The payee is not in the current policy.
    /// @param owner The owner.
    /// @param agent The agent.
    /// @param payee The payee.
    error PayeeNotAllowed(address owner, address agent, address payee);
    /// @notice The payee's daily cap would be exceeded.
    /// @param payee      The payee.
    /// @param spentToday Paid to it today.
    /// @param amount     The amount asked.
    /// @param dailyCap   Its daily cap.
    error DailyCapExceeded(address payee, uint256 spentToday, uint256 amount, uint256 dailyCap);
    /// @notice The agent's daily cap across all payees would be exceeded.
    /// @param spentToday Paid to all payees today.
    /// @param amount     The amount asked.
    /// @param cap        The agent's daily cap.
    error AgentDailyCapExceeded(uint256 spentToday, uint256 amount, uint256 cap);
    /// @notice The policy version's budget would be exceeded.
    /// @param used   Paid under this version.
    /// @param amount The amount asked.
    /// @param budget The budget.
    error BudgetExceeded(uint256 used, uint256 amount, uint256 budget);
    /// @notice The agent already made the most payments allowed today.
    /// @param count Payments made today.
    /// @param max   The daily limit.
    error DailyPaymentCountExceeded(uint256 count, uint256 max);
    /// @notice The amount is above the approval threshold and no matching approved request exists.
    /// @param amount        The amount asked.
    /// @param approvalAbove The threshold.
    error ApprovalRequired(uint256 amount, uint256 approvalAbove);
    /// @notice The intent already paid.
    /// @param intentId The intent id.
    error IntentAlreadyUsed(bytes32 intentId);
    /// @notice This owner already paid this ref to this payee.
    /// @param payee      The payee.
    /// @param ref        The ref.
    /// @param paidIntent The intent that paid it.
    error RefAlreadyPaid(address payee, bytes32 ref, bytes32 paidIntent);
    /// @notice The payee refused the value.
    /// @param payee  The payee.
    /// @param amount The amount.
    error TransferFailed(address payee, uint256 amount);
    /// @notice The note is empty or longer than MAX_NOTE_BYTES.
    /// @param length The note length in bytes.
    error BadNoteLength(uint256 length);
    /// @notice The note was already posted.
    /// @param noteId The note id.
    error NoteAlreadyPosted(bytes32 noteId);

    // approvals
    /// @notice The request's expiry is not in (now, now + MAX_REQUEST_TTL].
    /// @param expiresAt The requested expiry.
    /// @param max       The latest expiry accepted now.
    error RequestExpiryOutOfRange(uint64 expiresAt, uint256 max);
    /// @notice The request was already recorded.
    /// @param id The request id.
    error RequestAlreadyExists(bytes32 id);
    /// @notice The request is unknown or no longer pending.
    /// @param id     The request id.
    /// @param status Its status.
    error RequestNotPending(bytes32 id, RequestStatus status);
    /// @notice The request belongs to another owner.
    /// @param id    The request id.
    /// @param owner The owner given.
    error WrongRequestOwner(bytes32 id, address owner);
    /// @notice The request has expired.
    /// @param id        The request id.
    /// @param expiresAt Its expiry.
    error RequestExpired(bytes32 id, uint64 expiresAt);

    // signatures and precompiles
    /// @notice The agent signature is not ML_DSA_87_SIGNATURE_BYTES long.
    /// @param length Its length.
    error InvalidSignatureLength(uint256 length);
    /// @notice The account has no registered PQC key.
    /// @param account The account.
    error PqcKeyNotRegistered(address account);
    /// @notice The account's PQC key is not ML-DSA-87.
    /// @param account     The account.
    /// @param algorithmId Its algorithm id.
    error UnsupportedKeyAlgorithm(address account, uint8 algorithmId);
    /// @notice The account's PQC key is not ML_DSA_87_PUBLIC_KEY_BYTES long.
    /// @param account The account.
    /// @param length  Its length.
    error UnexpectedPqcKey(address account, uint256 length);
    /// @notice The ML-DSA-87 signature does not verify under the account's key.
    /// @param account The account.
    error InvalidPqcSignature(address account);
    /// @notice A PQC precompile is missing or answered malformed data (fails closed).
    error PqcPrecompileUnavailable();

    // ─────────────────────────── Modifiers ───────────────────────────

    /// One state-changing call at a time: a payee receiving value cannot call
    /// back into any state-changing function.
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

    /// @inheritdoc IPurser
    function policyDigest(
        address owner,
        address agent,
        uint64 version,
        PolicyTerms calldata terms,
        PayeeRule[] calldata payees
    ) public view returns (bytes32 digest) {
        digest = keccak256(
            abi.encode(
                POLICY_TYPEHASH,
                block.chainid,
                address(this),
                owner,
                agent,
                version,
                terms.validUntil,
                terms.relayBy,
                terms.agentDailyCap,
                terms.budget,
                terms.maxPaymentsPerDay,
                terms.approvalAbove,
                keccak256(abi.encode(payees))
            )
        );
    }

    /// @inheritdoc IPurser
    /// @dev Uses the next version (current + 1): the memo is only valid until
    ///      another policy for this (owner, agent) lands.
    function policyMemo(address owner, address agent, PolicyTerms calldata terms, PayeeRule[] calldata payees)
        external
        view
        returns (string memory memo)
    {
        uint64 version = _policies[owner][agent].version + 1;
        memo = string(_withHex(POLICY_MEMO_PREFIX, policyDigest(owner, agent, version, terms, payees)));
    }

    /// @inheritdoc IPurser
    /// @dev Enforces: owner and agent nonzero and distinct; relayBy not passed;
    ///      validUntil in the future; at most MAX_PAYEES payees, each nonzero,
    ///      not the owner, not the agent, not this contract, not repeated, with
    ///      dailyCap > 0 and a 1..32 byte label; the signed bytes unused, the
    ///      memo equal to `policyMemo(...)`, and the ML-DSA-87 signature valid
    ///      under the owner's registered key. `msg.sender` is irrelevant.
    ///      agentDailyCap, budget, maxPaymentsPerDay and approvalAbove may take
    ///      any value (0 = no such limit).
    function setPolicy(
        address owner,
        address agent,
        PolicyTerms calldata terms,
        PayeeRule[] calldata payees,
        bytes calldata body,
        bytes calldata authInfo,
        bytes calldata classicalSig
    ) external nonReentrant {
        _checkPolicy(owner, agent, terms, payees);

        PolicyRecord storage pol = _policies[owner][agent];
        uint64 version = pol.version + 1;
        bytes32 digest = policyDigest(owner, agent, version, terms, payees);
        (bytes32 nativeTx, bytes memory pubkey) =
            _authenticateOwner(owner, _withHex(POLICY_MEMO_PREFIX, digest), body, authInfo, classicalSig);

        if (version == 1) {
            address[] storage agents = _agents[owner];
            if (agents.length == 0) ++_ownerTotal;
            agents.push(agent);
        }
        pol.version = version;
        pol.validUntil = terms.validUntil;
        pol.updatedAt = uint64(block.timestamp);
        pol.relayBy = terms.relayBy;
        pol.nativeTx = nativeTx;
        pol.digest = digest;
        pol.agentDailyCap = terms.agentDailyCap;
        pol.budget = terms.budget;
        pol.budgetUsed = 0; // the budget is per version
        pol.approvalAbove = terms.approvalAbove;
        pol.maxPaymentsPerDay = terms.maxPaymentsPerDay;

        PayeeRule[] storage list = _payees[owner][agent][version];
        mapping(address => uint128) storage caps = _caps[owner][agent][version];
        for (uint256 i = 0; i < payees.length; ++i) {
            PayeeRule calldata r = payees[i];
            PayeeRule storage s = list.push();
            s.payee = r.payee;
            s.dailyCap = r.dailyCap;
            s.label = r.label;
            caps[r.payee] = r.dailyCap;
        }

        emit PolicySet(owner, agent, version, terms, payees, nativeTx, keccak256(pubkey), digest);
    }

    // ───────────────────────── Agent actions ─────────────────────────

    /// @inheritdoc IPurser
    function intentId(PaymentIntent calldata p) public view returns (bytes32 id) {
        id = keccak256(
            abi.encode(
                INTENT_TYPEHASH,
                block.chainid,
                address(this),
                p.owner,
                p.agent,
                p.payee,
                p.amount,
                p.ref,
                p.version,
                p.deadline,
                p.salt,
                keccak256(bytes(p.purpose))
            )
        );
    }

    /// @inheritdoc IPurser
    function intentMessage(PaymentIntent calldata p) external view returns (string memory message) {
        message = string(_withHex(PAY_PREFIX, intentId(p)));
    }

    /// @inheritdoc IPurser
    /// @dev Enforces, in this order: p.owner == msg.sender; amount > 0 and
    ///      == msg.value; deadline not passed; purpose 1..140 bytes; deadline
    ///      at most MAX_INTENT_TTL ahead; a policy for (owner, agent) that has
    ///      not expired; p.version == the current version; payee in it;
    ///      payee daily cap; agent daily cap across payees (when set); budget
    ///      of this version (when set); payments today < maxPaymentsPerDay
    ///      (when set); above approvalAbove (when set) an approved, unexpired
    ///      request of this version for exactly this payment; intent unused;
    ///      ref (when nonzero) not yet paid by this owner to this payee; a
    ///      4627-byte signature valid under the agent's registered ML-DSA-87
    ///      key. All state is written before the value is forwarded.
    function pay(PaymentIntent calldata p, bytes calldata agentSig) external payable nonReentrant {
        if (p.owner != msg.sender) revert CallerNotOwner(msg.sender, p.owner);
        if (p.amount == 0) revert ZeroAmount();
        if (p.amount != msg.value) revert ValueMismatch(p.amount, msg.value);
        // slither-disable-next-line timestamp -- minutes-scale deadline; validator drift is irrelevant
        if (block.timestamp > p.deadline) revert IntentExpired(p.deadline);
        uint256 purposeLength = bytes(p.purpose).length;
        if (purposeLength == 0 || purposeLength > MAX_PURPOSE_BYTES) revert BadPurposeLength(purposeLength);
        uint256 maxDeadline = block.timestamp + MAX_INTENT_TTL;
        if (p.deadline > maxDeadline) revert DeadlineTooFar(p.deadline, maxDeadline);

        PolicyRecord storage pol = _policies[p.owner][p.agent];
        uint64 version = _livePolicyVersion(pol, p.owner, p.agent);
        if (p.version != version) revert StaleIntent(p.version, version);
        uint128 cap = _caps[p.owner][p.agent][version][p.payee];
        if (cap == 0) revert PayeeNotAllowed(p.owner, p.agent, p.payee);

        uint64 today = _today();
        DaySpend storage spend = _spent[p.owner][p.agent][p.payee];
        uint256 spent = spend.day == today ? spend.amount : 0;
        // Compare with what is left instead of adding: nothing can overflow,
        // and a cap lowered below today's spend simply leaves nothing.
        if (spent >= cap || p.amount > cap - spent) revert DailyCapExceeded(p.payee, spent, p.amount, cap);
        _checkAgentLimits(pol, today, p.amount);
        bytes32 approval = _matchingApproval(pol, version, p);

        bytes32 id = intentId(p);
        if (_intents[id].owner != address(0)) revert IntentAlreadyUsed(id);
        if (p.ref != bytes32(0)) {
            bytes32 prior = _refPaidBy[p.payee][p.owner][p.ref];
            if (prior != bytes32(0)) revert RefAlreadyPaid(p.payee, p.ref, prior);
        }

        _verifyAgent(p.agent, _withHex(PAY_PREFIX, id), agentSig);

        // Effects.
        spend.day = today;
        spend.amount = uint128(spent + p.amount); // <= cap, a uint128
        _countAgentPayment(pol, today, p.amount);
        if (approval != bytes32(0)) _requests[approval].status = RequestStatus.Used;
        PaymentRecord[] storage list = _payments[p.owner];
        _intents[id] = IntentRecord({owner: p.owner, index: uint64(list.length)});
        if (p.ref != bytes32(0)) _refPaidBy[p.payee][p.owner][p.ref] = id;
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

        emit Paid(p.owner, p.payee, id, p.agent, version, p.amount, p.ref, p.purpose, keccak256(agentSig));

        // Interaction. No return data is copied, so a payee cannot make the
        // caller pay for a huge return buffer.
        address payee = p.payee;
        uint256 amount = p.amount;
        bool ok = false;
        // slither-disable-next-line assembly -- value call without copying return data
        assembly ("memory-safe") {
            ok := call(gas(), payee, amount, 0, 0, 0, 0)
        }
        if (!ok) revert TransferFailed(payee, amount);
    }

    /// @inheritdoc IPurser
    function noteId(Note calldata n) public view returns (bytes32 id) {
        id = keccak256(
            abi.encode(NOTE_TYPEHASH, block.chainid, address(this), n.owner, n.agent, n.salt, keccak256(bytes(n.text)))
        );
    }

    /// @inheritdoc IPurser
    function noteMessage(Note calldata n) external view returns (string memory message) {
        message = string(_withHex(NOTE_PREFIX, noteId(n)));
    }

    /// @inheritdoc IPurser
    /// @dev Enforces: msg.sender is n.owner or n.agent; the agent has (or had)
    ///      a policy from this owner, expired or frozen ones included, so an
    ///      agent can still report after its policy ends; text 1..280 bytes;
    ///      note id unused; a 4627-byte signature valid under the agent's key
    ///      (required on both paths: EVM transactions are classical-only).
    function postNote(Note calldata n, bytes calldata agentSig) external nonReentrant {
        if (msg.sender != n.owner && msg.sender != n.agent) {
            revert CallerNotOwnerOrAgent(msg.sender, n.owner, n.agent);
        }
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

    // ─────────────────────────── Approvals ───────────────────────────

    /// @inheritdoc IPurser
    function requestId(ApprovalRequest calldata r) public view returns (bytes32 id) {
        id = keccak256(
            abi.encode(
                REQUEST_TYPEHASH,
                block.chainid,
                address(this),
                r.owner,
                r.agent,
                r.payee,
                r.amount,
                r.ref,
                r.expiresAt,
                r.salt,
                keccak256(bytes(r.purpose))
            )
        );
    }

    /// @inheritdoc IPurser
    function requestMessage(ApprovalRequest calldata r) external view returns (string memory message) {
        message = string(_withHex(REQUEST_PREFIX, requestId(r)));
    }

    /// @inheritdoc IPurser
    /// @dev Enforces: msg.sender is r.owner or r.agent; a policy for (owner,
    ///      agent) that has not expired; payee in its current version;
    ///      amount > 0; purpose 1..140 bytes; now < expiresAt <= now +
    ///      MAX_REQUEST_TTL; request id unused; a 4627-byte signature valid
    ///      under the agent's registered ML-DSA-87 key.
    function requestApproval(ApprovalRequest calldata r, bytes calldata agentSig) external nonReentrant {
        if (msg.sender != r.owner && msg.sender != r.agent) {
            revert CallerNotOwnerOrAgent(msg.sender, r.owner, r.agent);
        }
        PolicyRecord storage pol = _policies[r.owner][r.agent];
        uint64 version = _livePolicyVersion(pol, r.owner, r.agent);
        if (_caps[r.owner][r.agent][version][r.payee] == 0) revert PayeeNotAllowed(r.owner, r.agent, r.payee);
        if (r.amount == 0) revert ZeroAmount();
        uint256 purposeLength = bytes(r.purpose).length;
        if (purposeLength == 0 || purposeLength > MAX_PURPOSE_BYTES) revert BadPurposeLength(purposeLength);
        uint256 maxExpiry = block.timestamp + MAX_REQUEST_TTL;
        // slither-disable-next-line timestamp -- hours-scale expiry
        if (r.expiresAt <= block.timestamp || r.expiresAt > maxExpiry) {
            revert RequestExpiryOutOfRange(r.expiresAt, maxExpiry);
        }
        bytes32 id = requestId(r);
        RequestRecord storage rec = _requests[id];
        if (rec.status != RequestStatus.None) revert RequestAlreadyExists(id);

        _verifyAgent(r.agent, _withHex(REQUEST_PREFIX, id), agentSig);

        ApprovalRequest storage s = rec.request;
        s.owner = r.owner;
        s.agent = r.agent;
        s.payee = r.payee;
        s.amount = r.amount;
        s.ref = r.ref;
        s.expiresAt = r.expiresAt;
        s.salt = r.salt;
        s.purpose = r.purpose;
        rec.status = RequestStatus.Pending;
        rec.policyVersion = version;
        rec.createdAt = uint64(block.timestamp);
        _requestIds[r.owner].push(id);

        emit ApprovalRequested(r.owner, r.agent, id, r.payee, r.amount, r.ref, r.expiresAt, r.purpose);
    }

    /// @inheritdoc IPurser
    function approveMemo(bytes32 id) external pure returns (string memory memo) {
        memo = string(_withHex(APPROVE_MEMO_PREFIX, id));
    }

    /// @inheritdoc IPurser
    function declineMemo(bytes32 id) external pure returns (string memory memo) {
        memo = string(_withHex(DECLINE_MEMO_PREFIX, id));
    }

    /// @inheritdoc IPurser
    /// @dev Enforces: the request is pending, belongs to `owner` and has not
    ///      expired; the owner's native transaction is unused, its memo is
    ///      approveMemo(id) and its ML-DSA-87 signature is valid under the
    ///      owner's registered key (exactly like setPolicy).
    function approve(
        address owner,
        bytes32 id,
        bytes calldata body,
        bytes calldata authInfo,
        bytes calldata classicalSig
    ) external nonReentrant {
        RequestRecord storage rec = _pendingRequest(owner, id);
        (bytes32 nativeTx,) = _authenticateOwner(owner, _withHex(APPROVE_MEMO_PREFIX, id), body, authInfo, classicalSig);
        rec.status = RequestStatus.Approved;
        ApprovalRequest storage r = rec.request;
        _approvedFor[_paymentKey(r.owner, r.agent, r.payee, r.amount, r.ref, keccak256(bytes(r.purpose)))] = id;
        emit Approved(owner, id, nativeTx);
    }

    /// @inheritdoc IPurser
    function decline(
        address owner,
        bytes32 id,
        bytes calldata body,
        bytes calldata authInfo,
        bytes calldata classicalSig
    ) external nonReentrant {
        RequestRecord storage rec = _pendingRequest(owner, id);
        (bytes32 nativeTx,) = _authenticateOwner(owner, _withHex(DECLINE_MEMO_PREFIX, id), body, authInfo, classicalSig);
        rec.status = RequestStatus.Declined;
        emit Declined(owner, id, nativeTx);
    }

    // ──────────────────────────── Views ──────────────────────────────

    /// @notice Check an owner's native transaction without recording anything:
    ///         its memo, its hash, whether its signed bytes were already used
    ///         here, and whether `account`'s registered ML-DSA-87 key signed
    ///         it. Lets a relayer pre-flight setPolicy / approve / decline and
    ///         anyone re-run the check live.
    /// @param account      The account whose key should have signed.
    /// @param body         TxRaw.body_bytes.
    /// @param authInfo     TxRaw.auth_info_bytes.
    /// @param classicalSig TxRaw.signatures[0].
    /// @return memo     The transaction memo (compare with `policyMemo`).
    /// @return nativeTx sha256 of the TxRaw, as explorers show it.
    /// @return used     Whether the signed bytes already authorised an action.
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
        used = proofUsed[keccak256(p.signBytes)];
        valid = false;
        (bool registered, uint8 algorithmId, bytes memory pubkey) = _keyStatus(account);
        if (registered && algorithmId == ALG_ML_DSA_87 && pubkey.length == ML_DSA_87_PUBLIC_KEY_BYTES) {
            valid = _pqcVerify(pubkey, body[p.sigStart:p.sigEnd], p.signBytes);
        }
    }

    /// @inheritdoc IPurser
    /// @dev budgetUsed counts the current version; agentSpentToday and
    ///      agentPaymentsToday count the current UTC day (zero after rollover).
    function policyOf(address owner, address agent) external view returns (Policy memory policy) {
        PolicyRecord storage pol = _policies[owner][agent];
        policy.version = pol.version;
        policy.validUntil = pol.validUntil;
        policy.updatedAt = pol.updatedAt;
        policy.relayBy = pol.relayBy;
        policy.nativeTx = pol.nativeTx;
        policy.digest = pol.digest;
        policy.agentDailyCap = pol.agentDailyCap;
        policy.budget = pol.budget;
        policy.budgetUsed = pol.budgetUsed;
        policy.maxPaymentsPerDay = pol.maxPaymentsPerDay;
        policy.approvalAbove = pol.approvalAbove;
        if (pol.day == _today()) {
            policy.agentSpentToday = pol.spentToday;
            policy.agentPaymentsToday = pol.paymentsToday;
        }
    }

    /// @inheritdoc IPurser
    /// @dev Empty when no policy was ever set. Expired policies still list
    ///      their payees; check `policyOf(...).validUntil`.
    function payeesOf(address owner, address agent)
        external
        view
        returns (PayeeRule[] memory payees, uint256[] memory spentToday)
    {
        payees = _payees[owner][agent][_policies[owner][agent].version];
        spentToday = new uint256[](payees.length);
        uint64 today = _today();
        for (uint256 i = 0; i < payees.length; ++i) {
            DaySpend storage s = _spent[owner][agent][payees[i].payee];
            if (s.day == today) spentToday[i] = s.amount;
        }
    }

    /// @inheritdoc IPurser
    function agentsOf(address owner) external view returns (address[] memory agents) {
        agents = _agents[owner];
    }

    /// @inheritdoc IPurser
    function paymentCount(address owner) external view returns (uint256 count) {
        count = _payments[owner].length;
    }

    /// @inheritdoc IPurser
    /// @dev `offset` counts from the newest payment; at most MAX_PAGE results.
    function recentPayments(address owner, uint256 offset, uint256 limit) external view returns (Payment[] memory page) {
        PaymentRecord[] storage all = _payments[owner];
        uint256 total = all.length;
        uint256 n = _pageSize(total, offset, limit);
        page = new Payment[](n);
        for (uint256 i = 0; i < n; ++i) {
            PaymentRecord storage r = all[total - 1 - offset - i];
            page[i] = Payment({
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

    /// @inheritdoc IPurser
    function noteCount(address owner) external view returns (uint256 count) {
        count = _notes[owner].length;
    }

    /// @inheritdoc IPurser
    /// @dev `offset` counts from the newest note; at most MAX_PAGE results.
    function recentNotes(address owner, uint256 offset, uint256 limit)
        external
        view
        returns (NoteRecord[] memory page)
    {
        NoteRecord[] storage all = _notes[owner];
        uint256 total = all.length;
        uint256 n = _pageSize(total, offset, limit);
        page = new NoteRecord[](n);
        for (uint256 i = 0; i < n; ++i) {
            page[i] = all[total - 1 - offset - i];
        }
    }

    /// @inheritdoc IPurser
    function requestOf(bytes32 id)
        external
        view
        returns (ApprovalRequest memory request, RequestStatus status, uint64 policyVersion, uint64 createdAt)
    {
        RequestRecord storage rec = _requests[id];
        return (rec.request, rec.status, rec.policyVersion, rec.createdAt);
    }

    /// @inheritdoc IPurser
    function requestCount(address owner) external view returns (uint256 count) {
        count = _requestIds[owner].length;
    }

    /// @inheritdoc IPurser
    /// @dev `offset` counts from the newest request; at most MAX_PAGE results.
    function recentRequests(address owner, uint256 offset, uint256 limit)
        external
        view
        returns (RequestView[] memory page)
    {
        bytes32[] storage ids = _requestIds[owner];
        uint256 total = ids.length;
        uint256 n = _pageSize(total, offset, limit);
        page = new RequestView[](n);
        for (uint256 i = 0; i < n; ++i) {
            bytes32 id = ids[total - 1 - offset - i];
            RequestRecord storage rec = _requests[id];
            page[i] = RequestView({
                requestId: id,
                request: rec.request,
                status: rec.status,
                policyVersion: rec.policyVersion,
                createdAt: rec.createdAt
            });
        }
    }

    /// @inheritdoc IPurser
    function intentUsed(bytes32 id) external view returns (bool used) {
        used = _intents[id].owner != address(0);
    }

    /// @inheritdoc IPurser
    function paymentForRef(address payee, address owner, bytes32 ref)
        external
        view
        returns (bytes32 paidIntent, uint256 amount)
    {
        paidIntent = _refPaidBy[payee][owner][ref];
        amount = 0;
        if (paidIntent != bytes32(0)) amount = _payments[owner][_intents[paidIntent].index].amount;
    }

    /// @inheritdoc IPurser
    function stats() external view returns (uint256 owners, uint256 payments, uint256 volume, uint256 notes) {
        return (_ownerTotal, _paymentTotal, _volume, _noteTotal);
    }

    // ─────────────────────────── Internals ───────────────────────────

    function _checkPolicy(address owner, address agent, PolicyTerms calldata terms, PayeeRule[] calldata payees)
        private
        view
    {
        if (owner == address(0)) revert ZeroOwner();
        if (agent == address(0)) revert ZeroAgent();
        if (agent == owner) revert AgentIsOwner(agent);
        // slither-disable-next-line timestamp -- minutes-scale deadline; validator drift is irrelevant
        if (block.timestamp > terms.relayBy) revert ProofExpired(terms.relayBy);
        // slither-disable-next-line timestamp -- day-scale expiry
        if (terms.validUntil <= block.timestamp) revert ValidUntilInPast(terms.validUntil);
        uint256 n = payees.length;
        if (n > MAX_PAYEES) revert TooManyPayees(n);
        for (uint256 i = 0; i < n; ++i) {
            PayeeRule calldata r = payees[i];
            address payee = r.payee;
            if (payee == address(0)) revert ZeroPayee(i);
            if (payee == owner) revert PayeeIsOwner(i);
            if (payee == agent) revert PayeeIsAgent(i);
            if (payee == address(this)) revert PayeeIsGuard(i);
            for (uint256 j = 0; j < i; ++j) {
                if (payees[j].payee == payee) revert DuplicatePayee(payee);
            }
            if (r.dailyCap == 0) revert ZeroDailyCap(payee);
            uint256 labelLength = bytes(r.label).length;
            if (labelLength == 0 || labelLength > MAX_LABEL_BYTES) revert BadLabelLength(payee, labelLength);
        }
    }

    /// The version of a policy that exists and has not expired.
    function _livePolicyVersion(PolicyRecord storage pol, address owner, address agent)
        private
        view
        returns (uint64 version)
    {
        version = pol.version;
        if (version == 0) revert NoPolicy(owner, agent);
        // slither-disable-next-line timestamp -- day-scale expiry
        if (block.timestamp > pol.validUntil) revert PolicyExpired(owner, agent, pol.validUntil);
    }

    /// The agent's limits across payees: daily amount, budget of this
    /// version and number of payments today (each only when set).
    function _checkAgentLimits(PolicyRecord storage pol, uint64 today, uint256 amount) private view {
        bool sameDay = pol.day == today;
        uint256 spentToday = sameDay ? pol.spentToday : 0;
        uint256 cap = pol.agentDailyCap;
        if (cap != 0 && (spentToday >= cap || amount > cap - spentToday)) {
            revert AgentDailyCapExceeded(spentToday, amount, cap);
        }
        uint256 used = pol.budgetUsed;
        uint256 budget = pol.budget;
        if (budget != 0 && (used >= budget || amount > budget - used)) revert BudgetExceeded(used, amount, budget);
        uint256 count = sameDay ? pol.paymentsToday : 0;
        uint256 maxCount = pol.maxPaymentsPerDay;
        if (maxCount != 0 && count >= maxCount) revert DailyPaymentCountExceeded(count, maxCount);
    }

    /// Records a payment in the agent's day counters and the version budget.
    /// The counters saturate instead of wrapping (they can only exceed a
    /// uint128 when no cap is set).
    function _countAgentPayment(PolicyRecord storage pol, uint64 today, uint256 amount) private {
        bool sameDay = pol.day == today;
        uint256 spentToday = sameDay ? pol.spentToday : 0;
        uint256 count = sameDay ? pol.paymentsToday : 0;
        pol.day = today;
        pol.spentToday = _saturate128(spentToday + amount);
        pol.paymentsToday = count < type(uint32).max ? uint32(count + 1) : type(uint32).max;
        pol.budgetUsed = _saturate128(uint256(pol.budgetUsed) + amount);
    }

    /// Above the approval threshold: the id of the approved, unexpired request
    /// of this policy version for exactly this payment, or ApprovalRequired.
    /// Zero when no approval is needed.
    function _matchingApproval(PolicyRecord storage pol, uint64 version, PaymentIntent calldata p)
        private
        view
        returns (bytes32 id)
    {
        id = bytes32(0);
        uint256 threshold = pol.approvalAbove;
        if (threshold == 0 || p.amount <= threshold) return id;
        id = _approvedFor[_paymentKey(p.owner, p.agent, p.payee, p.amount, p.ref, keccak256(bytes(p.purpose)))];
        RequestRecord storage rec = _requests[id];
        // slither-disable-next-line timestamp -- hours-scale expiry
        if (
            id == bytes32(0) || rec.status != RequestStatus.Approved || block.timestamp >= rec.request.expiresAt
                || rec.policyVersion != version
        ) revert ApprovalRequired(p.amount, threshold);
    }

    /// What an approval binds a later payment to.
    function _paymentKey(
        address owner,
        address agent,
        address payee,
        uint256 amount,
        bytes32 ref,
        bytes32 purposeHash
    ) private pure returns (bytes32) {
        return keccak256(abi.encode(owner, agent, payee, amount, ref, purposeHash));
    }

    /// A request `owner` may still approve or decline.
    function _pendingRequest(address owner, bytes32 id) private view returns (RequestRecord storage rec) {
        rec = _requests[id];
        if (rec.status != RequestStatus.Pending) revert RequestNotPending(id, rec.status);
        if (rec.request.owner != owner) revert WrongRequestOwner(id, owner);
        uint64 expiresAt = rec.request.expiresAt;
        // slither-disable-next-line timestamp -- hours-scale expiry
        if (block.timestamp >= expiresAt) revert RequestExpired(id, expiresAt);
    }

    /// Verify that `owner` signed the native transaction with its registered
    /// ML-DSA-87 key and that its memo is `expectedMemo`. Burns the signed
    /// bytes so they can never authorise anything again.
    function _authenticateOwner(
        address owner,
        bytes memory expectedMemo,
        bytes calldata body,
        bytes calldata authInfo,
        bytes calldata classicalSig
    ) private returns (bytes32 nativeTx, bytes memory pubkey) {
        HybridTx.Parsed memory p = HybridTx.parse(body, authInfo, classicalSig, bytes(nativeChainId));

        // Keyed on what the owner's key signed, not on the TxRaw hash: the
        // classical signature is not verified here, so a relayer could vary it.
        bytes32 proofId = keccak256(p.signBytes);
        if (proofUsed[proofId]) revert ProofAlreadyUsed(proofId);

        bytes calldata memo = body[p.memoStart:p.memoEnd];
        // Equal keccak256 digests mean equal bytes (collision resistance).
        if (keccak256(memo) != keccak256(expectedMemo)) revert WrongMemo(memo, expectedMemo);

        pubkey = _registeredKey(owner);
        if (!_pqcVerify(pubkey, body[p.sigStart:p.sigEnd], p.signBytes)) revert InvalidPqcSignature(owner);

        proofUsed[proofId] = true;
        nativeTx = p.txHash;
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
        pubkey = key;
    }

    function _keyStatus(address account) private view returns (bool registered, uint8 algorithmId, bytes memory pubkey) {
        // slither-disable-next-line low-level-calls -- precompile; the answer is length-checked below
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
        // slither-disable-next-line low-level-calls -- precompile; the answer is length-checked below
        (bool ok, bytes memory ret) =
            PQC_VERIFY.staticcall(abi.encodeCall(IQorePQC.pqcVerify, (pubkey, signature, message)));
        if (!ok) return false; // the precompile rejects malformed input by reverting
        // Exactly one ABI-encoded bool. abi.decode also reverts on any word
        // other than 0 or 1, so a misbehaving precompile can never read as valid.
        if (ret.length != 32) revert PqcPrecompileUnavailable();
        return abi.decode(ret, (bool));
    }

    /// The current UTC day number (days since 1970-01-01).
    function _today() private view returns (uint64) {
        return uint64(block.timestamp / 1 days);
    }

    function _saturate128(uint256 x) private pure returns (uint128) {
        return x > type(uint128).max ? type(uint128).max : uint128(x);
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
        for (uint256 i = 0; i < n; ++i) {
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
        for (uint256 i = 0; i < 32; ++i) {
            uint8 b = uint8(v[i]);
            out[2 + 2 * i] = digits[b >> 4];
            out[3 + 2 * i] = digits[b & 0x0f];
        }
    }
}

