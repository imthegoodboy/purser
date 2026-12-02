# Purser contract (v2)

`contracts/contracts/Purser.sol` implements `IPurser.sol`; `HybridTx.sol` parses the owner's
native transactions. v2 is a fresh deployment (address recorded in
`contracts/deployments/qorechain-diana.json` and `generated/purser.ts` once deployed). The v1
contract (QoreGuard) stays at
[`0xA279D4c67483cc04497E9A88834c9AF7614f91D5`](https://explore.qore.network/address/0xA279D4c67483cc04497E9A88834c9AF7614f91D5)
(record: `contracts/deployments/qorechain-diana.qoreguard-v1.json`).

No admin, no upgrade path, no `receive`/`fallback`: it never holds QOR. Solidity pinned to 0.8.28
(via-IR, 200 runs). Flattened source for audit: `docs/audit/Purser.flat.sol`.

## What changed from v1

- **Policy terms** signed with the payees: `relayBy` (a signed policy must be relayed by then;
  the dashboard uses now + 30 min), `agentDailyCap` (per UTC day across all payees),
  `budget` (total per policy version), `maxPaymentsPerDay`, `approvalAbove`. 0 = no such limit.
- **Replay key** is `keccak256(signBytes)` (what the owner's ML-DSA-87 key signed), not the
  TxRaw hash: the classical signature is not verified, so a relayer could vary it.
- **Intents sign the policy version** (`StaleIntent`) and may be at most 1 hour ahead
  (`DeadlineTooFar`).
- **Invoice refs are per payer**: `paymentForRef(payee, owner, ref)`.
- **Payee ≠ agent** (`PayeeIsAgent`).
- **postNote** may also be sent by the agent's own account.
- **Approvals of large payments**: above `approvalAbove` a payment needs a request the agent
  signed and the owner approved with another ML-DSA-87-signed native transaction.
- **HybridTx** bounds every read by the enclosing message: malformed input reverts
  `MalformedTx`, never a Panic. Valid transactions parse byte-for-byte as before.
- Renamed QoreGuard → Purser (typehashes and signed strings use `Purser` / `purser:`).

## Signed formats

All agent signatures are ML-DSA-87 over the QoreSign bytes
`"qorechain-msg-v1|" + nativeChainId + "|" + data` (`nativeChainId` = `qorechain-diana`).
All owner authorisations are a QoreX-signed native transaction (a 1 uqor self-transfer) whose
memo is the string below; `HybridTx` rebuilds the hybrid sign bytes v2
`"qorechain-pqc-hybrid-v2" ‖ be64(len chainId) ‖ chainId ‖ be32(len body′) ‖ body′ ‖ be32(len authInfo) ‖ authInfo`
(body′ = TxBody without extension field 1023) and `pqcVerify` checks the signature against the
key from `pqcKeyStatus` (registered, algorithm 1, 2,592 bytes). Each signed-bytes value works once.

| What | Who signs | Signed string |
| --- | --- | --- |
| Policy | owner (native tx memo) | `purser:v1:policy:0x` + hex(policyDigest) |
| Approve request | owner (native tx memo) | `purser:v1:approve:0x` + hex(requestId) |
| Decline request | owner (native tx memo) | `purser:v1:decline:0x` + hex(requestId) |
| Payment intent | agent (QoreSign data) | `purser:pay:v1:0x` + hex(intentId) |
| Note | agent (QoreSign data) | `purser:note:v1:0x` + hex(noteId) |
| Approval request | agent (QoreSign data) | `purser:request:v1:0x` + hex(requestId) |

Hex is `0x` + 64 lowercase digits. Hashes (`abi.encode`, fields in this order; not EIP-712):

```
POLICY_TYPEHASH  = keccak256("PurserPolicy(uint256 chainId,address guard,address owner,address agent,uint64 version,uint64 validUntil,uint64 relayBy,uint128 agentDailyCap,uint128 budget,uint32 maxPaymentsPerDay,uint128 approvalAbove,bytes32 payeesHash)")
INTENT_TYPEHASH  = keccak256("PurserPaymentIntent(uint256 chainId,address guard,address owner,address agent,address payee,uint256 amount,bytes32 ref,uint64 version,uint64 deadline,uint64 salt,bytes32 purposeHash)")
NOTE_TYPEHASH    = keccak256("PurserNote(uint256 chainId,address guard,address owner,address agent,uint64 salt,bytes32 textHash)")
REQUEST_TYPEHASH = keccak256("PurserApprovalRequest(uint256 chainId,address guard,address owner,address agent,address payee,uint256 amount,bytes32 ref,uint64 expiresAt,uint64 salt,bytes32 purposeHash)")

policyDigest = keccak256(abi.encode(POLICY_TYPEHASH, block.chainid, address(this), owner, agent, version,
                 terms.validUntil, terms.relayBy, terms.agentDailyCap, terms.budget, terms.maxPaymentsPerDay,
                 terms.approvalAbove, keccak256(abi.encode(payees))))          // version = current + 1
intentId     = keccak256(abi.encode(INTENT_TYPEHASH, block.chainid, address(this), owner, agent, payee,
                 amount, ref, version, deadline, salt, keccak256(bytes(purpose))))
noteId       = keccak256(abi.encode(NOTE_TYPEHASH, block.chainid, address(this), owner, agent, salt,
                 keccak256(bytes(text))))
requestId    = keccak256(abi.encode(REQUEST_TYPEHASH, block.chainid, address(this), owner, agent, payee,
                 amount, ref, expiresAt, salt, keccak256(bytes(purpose))))
```

`payees` is `PayeeRule[] { address payee; uint128 dailyCap; string label; }`. Clients get the
strings from `policyMemo`, `approveMemo`, `declineMemo`, `intentMessage`, `noteMessage`,
`requestMessage`.

## What it enforces

### `setPolicy(owner, agent, terms, payees[], body, authInfo, classicalSig)` — anyone may relay

`terms = PolicyTerms { uint64 validUntil; uint64 relayBy; uint128 agentDailyCap; uint128 budget; uint32 maxPaymentsPerDay; uint128 approvalAbove; }`.
In order: owner and agent non-zero and different; `block.timestamp <= relayBy`; `validUntil` in
the future; at most 16 payees, each non-zero, not the owner, not the agent, not the contract, not
repeated, `dailyCap > 0`, label 1..32 bytes; then the proof: parses, signed bytes unused, memo
equals `policyMemo(...)`, owner's ML-DSA-87 signature valid. The cap terms take any value
(0 = no limit). A new version replaces the payee list wholesale (an empty list freezes the
agent), stores the accepted digest and resets `budgetUsed`; daily counters are not versioned.

### `pay(intent, agentSig)` — called by the owner's account through `MsgExecuteEVM`

`intent = PaymentIntent { owner; agent; payee; amount; ref; uint64 version; uint64 deadline; uint64 salt; string purpose; }`.
In order: `owner == msg.sender`; `amount > 0` and `== msg.value`; deadline not passed; purpose
1..140 bytes; deadline ≤ now + 1 hour; a policy exists and has not expired; `version` is the
current version; payee in it; payee spent today + amount ≤ dailyCap (per owner + agent + payee,
UTC day); agent spent today across payees + amount ≤ agentDailyCap (if set); budgetUsed + amount
≤ budget (if set); payments today < maxPaymentsPerDay (if set); if amount > approvalAbove (if set)
an `Approved`, unexpired request of this policy version for exactly (owner, agent, payee, amount,
ref, purpose); intent id unused; a non-zero `ref` not yet paid by this owner to this payee; the
agent's 4,627-byte ML-DSA-87 signature. All counters (and the request → `Used`) are written
before the value is forwarded with a low-level `call` (no return data copied), under a
reentrancy guard. Counters saturate at their type's maximum instead of wrapping.

### Approvals

- `requestApproval(request, agentSig)` — sent by the agent's own account or the owner's account.
  `request = ApprovalRequest { owner; agent; payee; amount; ref; uint64 expiresAt; uint64 salt; string purpose; }`.
  Policy exists and has not expired; payee in the current version; amount > 0; purpose 1..140
  bytes; `now < expiresAt ≤ now + 1 day`; request id unused; agent signature over
  `requestMessage`. Recorded as `Pending` with the current policy version.
- `approve(owner, requestId, body, authInfo, classicalSig)` / `decline(...)` — anyone may relay.
  The request must be `Pending`, belong to `owner` and not be expired; the proof is checked exactly
  like `setPolicy` (same single-use key) with memo `approveMemo(id)` / `declineMemo(id)`.
- Status: `None 0, Pending 1, Approved 2, Declined 3, Used 4` (expiry is computed by clients from
  `expiresAt`). An approval is single use and lapses with a new policy version or at `expiresAt`.

### `postNote(note, agentSig)`

Sent by `note.owner` or `note.agent`; the agent has (or had) a policy from this owner; text
1..280 bytes; note id unused; agent signature over `noteMessage` (also required when the agent
sends it itself: EVM transactions are classical-only).

## Views

`policyOf(owner, agent)` → `Policy { version, validUntil, updatedAt, relayBy, nativeTx, digest,
agentDailyCap, budget, budgetUsed, agentSpentToday, maxPaymentsPerDay, agentPaymentsToday,
approvalAbove }` (budgetUsed for the current version, the two `…Today` for the current UTC day);
`payeesOf` (with what each payee received today), `agentsOf`, `paymentCount`,
`recentPayments`, `recentNotes`, `recentRequests` (newest first, ≤ 50 per page), `noteCount`,
`requestCount`, `requestOf(id)`, `intentUsed`, `proofUsed(keccak256(signBytes))`, `noteUsed`,
`paymentForRef(payee, owner, ref)` → `(paidIntent, amount)`, `stats`, and
`checkProof(account, body, authInfo, classicalSig)` → `(memo, nativeTx, used, valid)` to
pre-flight any owner proof without recording anything.

Events: `PolicySet(owner, agent, version, terms, payees, nativeTx, ownerKeyHash, digest)`,
`Paid(owner, payee, intentId, agent, version, amount, ref, purpose, agentSigHash)`,
`NotePosted(owner, agent, noteId, text, agentSigHash)`,
`ApprovalRequested(owner, agent, requestId, payee, amount, ref, expiresAt, purpose)`,
`Approved(owner, requestId, nativeTx)`, `Declined(owner, requestId, nativeTx)`.

Session key `allowed_evm_calls`: `PAY_SELECTOR`, `POSTNOTE_SELECTOR` and (if the owner's account
relays requests) `REQUEST_APPROVAL_SELECTOR`, exported by `generated/purser.ts`.

## Errors

| Error | When |
| --- | --- |
| `ZeroOwner`, `ZeroAgent`, `AgentIsOwner` | bad policy parties |
| `ProofExpired(relayBy)` | the signed policy was relayed after `relayBy` |
| `ValidUntilInPast` | policy expiry not in the future |
| `TooManyPayees`, `ZeroPayee`, `PayeeIsOwner`, `PayeeIsAgent`, `PayeeIsGuard`, `DuplicatePayee`, `ZeroDailyCap`, `BadLabelLength` | bad payee rules |
| `WrongMemo` | the owner signed something else |
| `ProofAlreadyUsed(proofId)` | owner proof replayed (any classicalSig / tx-hash variant) |
| `CallerNotOwner` | `pay` from another account than the intent's owner |
| `CallerNotOwnerOrAgent` | `postNote` / `requestApproval` from neither owner nor agent |
| `NoPolicy`, `PolicyExpired` | no live policy for (owner, agent) |
| `ZeroAmount`, `ValueMismatch`, `IntentExpired`, `BadPurposeLength` | bad intent |
| `DeadlineTooFar(deadline, max)` | intent deadline more than 1 hour ahead |
| `StaleIntent(version, currentVersion)` | intent signed for another policy version |
| `PayeeNotAllowed` | payee not in the current policy |
| `DailyCapExceeded` | per-payee daily limit |
| `AgentDailyCapExceeded(spentToday, amount, cap)` | agent's daily limit across payees |
| `BudgetExceeded(used, amount, budget)` | the version's budget |
| `DailyPaymentCountExceeded(count, max)` | payments per day |
| `ApprovalRequired(amount, approvalAbove)` | above the threshold without a matching approval |
| `IntentAlreadyUsed`, `RefAlreadyPaid`, `NoteAlreadyPosted`, `RequestAlreadyExists` | replays |
| `RequestExpiryOutOfRange`, `RequestNotPending`, `WrongRequestOwner`, `RequestExpired` | approval requests |
| `TransferFailed` | the payee refused the value |
| `BadNoteLength` | note text length |
| `InvalidSignatureLength`, `PqcKeyNotRegistered`, `UnsupportedKeyAlgorithm`, `UnexpectedPqcKey`, `InvalidPqcSignature` | ML-DSA-87 checks |
| `PqcPrecompileUnavailable` | precompile missing or answering malformed data (fails closed) |
| `MalformedTx`, `MissingPqcSignature`, `DuplicatePqcSignature`, `UnsupportedPqcAlgorithm`, `UnexpectedPqcSignatureLength` | owner transaction parsing (`HybridTx`) |
| `ReentrantCall`, `InvalidNativeChainId` | guard / constructor |

## Gas

Measured in the Hardhat tests (EDR) with precompile doubles; "own" is the total minus the
doubles (196,685 per action: one `pqcKeyStatus` + one `pqcVerify`). The real precompile cost is
added on QoreChain.

| Action | own |
| --- | ---: |
| `setPolicy`, 2 payees (first / update) | 592,794 / 414,742 |
| `setPolicy`, 16 payees | 2,214,678 |
| `pay`, first of the day / same payee again | 388,248 / 319,858 |
| `pay`, ref + 140-byte purpose | 494,127 |
| `pay`, above threshold (approved) | 330,898 |
| `requestApproval` | 337,716 |
| `approve` | 214,685 |
| `postNote`, 60 / 280 bytes | 311,312 / 437,964 |

Runtime bytecode: 22,296 bytes (limit 24,576). v1 used 557,167 gas for a 2-payee `setPolicy` on
diana; v2 stores four more policy slots.

## Tests

`pnpm --filter contracts test`: 115 tests. Real ML-DSA-87 signatures from `@qorechain/qoresign`
(the bytes the off-chain signer signs are byte-identical to what the contract verifies), real
hybrid-signed transactions for `setPolicy` / `approve` / `decline`, every revert path, replay
across versions and proof variants, UTC day rollover for every daily limit, budgets per version,
approvals end to end, reentrancy by a malicious payee, failing precompiles, and `HybridTx` on a
real transaction and on malformed input.
