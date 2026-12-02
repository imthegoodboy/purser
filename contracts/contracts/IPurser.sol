// SPDX-License-Identifier: MIT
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
