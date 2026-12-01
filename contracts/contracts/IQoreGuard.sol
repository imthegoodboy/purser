// SPDX-License-Identifier: MIT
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
