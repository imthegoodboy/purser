/**
 * The QoreGuard contract ABI, written from contracts/contracts/IQoreGuard.sol
 * (structs as tuples). The deployed contract's full ABI (with its custom
 * errors) replaces this through src/generated/qoreguard.ts.
 */
import { parseAbi } from "viem";

const PAYEE_RULE = "(address payee, uint128 dailyCap, string label)";
const INTENT = "(address owner, address agent, address payee, uint256 amount, bytes32 ref, uint64 deadline, uint64 salt, string purpose)";
const NOTE = "(address owner, address agent, uint64 salt, string text)";
const POLICY = "(uint64 version, uint64 validUntil, uint64 updatedAt, bytes32 nativeTx)";
const PAYMENT = "(bytes32 intentId, address agent, address payee, uint256 amount, bytes32 ref, uint64 at, string purpose)";
const NOTE_RECORD = "(bytes32 noteId, address agent, uint64 at, string text)";

export const QOREGUARD_ABI = parseAbi([
  `event PolicySet(address indexed owner, address indexed agent, uint64 indexed version, uint64 validUntil, ${PAYEE_RULE}[] payees, bytes32 nativeTx, bytes32 ownerKeyHash)`,
  "event Paid(address indexed owner, address indexed payee, bytes32 indexed intentId, address agent, uint256 amount, bytes32 ref, string purpose, bytes32 agentSigHash)",
  "event NotePosted(address indexed owner, address indexed agent, bytes32 indexed noteId, string text, bytes32 agentSigHash)",

  "function nativeChainId() view returns (string)",

  `function policyDigest(address owner, address agent, uint64 version, uint64 validUntil, ${PAYEE_RULE}[] payees) view returns (bytes32)`,
  `function policyMemo(address owner, address agent, uint64 validUntil, ${PAYEE_RULE}[] payees) view returns (string)`,
  `function setPolicy(address owner, address agent, uint64 validUntil, ${PAYEE_RULE}[] payees, bytes body, bytes authInfo, bytes classicalSig)`,

  `function intentId(${INTENT} p) view returns (bytes32)`,
  `function intentMessage(${INTENT} p) view returns (string)`,
  `function pay(${INTENT} p, bytes agentSig) payable`,
  `function noteId(${NOTE} n) view returns (bytes32)`,
  `function noteMessage(${NOTE} n) view returns (string)`,
  `function postNote(${NOTE} n, bytes agentSig)`,

  `function policyOf(address owner, address agent) view returns (${POLICY})`,
  `function payeesOf(address owner, address agent) view returns (${PAYEE_RULE}[] payees, uint256[] spentToday)`,
  "function agentsOf(address owner) view returns (address[])",
  "function paymentCount(address owner) view returns (uint256)",
  `function recentPayments(address owner, uint256 offset, uint256 limit) view returns (${PAYMENT}[])`,
  "function noteCount(address owner) view returns (uint256)",
  `function recentNotes(address owner, uint256 offset, uint256 limit) view returns (${NOTE_RECORD}[])`,
  "function intentUsed(bytes32 id) view returns (bool)",
  "function paymentForRef(address payee, bytes32 ref) view returns (bytes32 intentId, uint256 amount, address owner)",
  "function stats() view returns (uint256 owners, uint256 payments, uint256 volume, uint256 notes)",
]);
