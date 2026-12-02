# QoreGuard contract

`contracts/contracts/QoreGuard.sol` · deployed on `qorechain-diana` at
[`0xA279D4c67483cc04497E9A88834c9AF7614f91D5`](https://explore.qore.network/address/0xA279D4c67483cc04497E9A88834c9AF7614f91D5)
(block 11,122,993). No admin, no upgrade path, no `receive`/`fallback`: it never holds QOR.

## What it enforces

### `setPolicy(owner, agent, validUntil, payees[], body, authInfo, classicalSig)`

Anyone may submit. Authority comes from the owner's ML-DSA-87 signature:

1. `body`, `authInfo`, `classicalSig` are the TxRaw fields of a native QoreChain transaction
   the owner signed in QoreX. `HybridTx.parse` reads the memo and the ML-DSA-87 signature
   (TxBody extension field 1023, `/qorechain.pqc.v1.PQCHybridSignature`, exactly 4,627
   bytes) and rebuilds the hybrid sign bytes v2:
   `"qorechain-pqc-hybrid-v2" ‖ be64(len chainId) ‖ chainId ‖ be32(len body′) ‖ body′ ‖ be32(len authInfo) ‖ authInfo`.
2. The memo must equal `"qoreguard:v1:policy:0x" + hex(digest)` where
   `digest = keccak256(abi.encode(POLICY_TYPEHASH, block.chainid, address(this), owner, agent, version, validUntil, keccak256(abi.encode(payees))))`
   and `version` is the current version + 1.
3. The owner's key comes from the `pqcKeyStatus` precompile (`0x…0a02`; must be
   registered, algorithm 1, 2,592 bytes) and the signature is checked by `pqcVerify`
   (`0x…0a01`).
4. The native transaction hash (sha256 of TxRaw) can authorise only one policy.

Checks: owner and agent non-zero and different; `validUntil` in the future; at most 16
payees, each non-zero, not the owner, not the contract, not repeated, `dailyCap > 0`, label
1..32 bytes. A new version replaces the payee list wholesale; an empty list freezes the agent.

### `pay(intent, agentSig)` — called by the owner's account through `MsgExecuteEVM`

In order: `intent.owner == msg.sender`; `amount > 0` and `== msg.value`; deadline not passed;
purpose 1..140 bytes; a policy for (owner, agent) exists and has not expired; payee in the
current version; spent today (UTC day, per owner + agent + payee) + amount ≤ dailyCap; the
intent id is unused; a non-zero `ref` has not been paid to this payee; the agent's
signature is exactly 4,627 bytes and verifies under the agent's registered ML-DSA-87 key
over the QoreSign bytes

```
"qorechain-msg-v1|" + "qorechain-diana" + "|" + "qoreguard:pay:v1:0x" + hex(intentId)
intentId = keccak256(abi.encode(INTENT_TYPEHASH, block.chainid, address(this), owner, agent,
                                payee, amount, ref, deadline, salt, keccak256(bytes(purpose))))
```

All state is written before the value is forwarded with a low-level `call` (no return data
copied), under a reentrancy guard. A payee that rejects the transfer reverts the payment.

### `postNote(note, agentSig)`

`note.owner == msg.sender`; the agent has (or had) a policy from this owner; text 1..280
bytes; note id unused; signature as above over `"qoreguard:note:v1:0x" + hex(noteId)`.

## Views

`policyOf`, `payeesOf` (with what each payee received today), `agentsOf`, `paymentCount`,
`recentPayments(owner, offset, limit)` and `recentNotes` (newest first, ≤ 50 per page),
`intentUsed`, `paymentForRef(payee, ref)` (merchants check an invoice was paid), `stats`,
`policyMemo` / `policyDigest` / `intentMessage` / `noteMessage` (what clients sign), and
`checkProof(account, body, authInfo, classicalSig)` (pre-flight a native proof without
recording anything).

## Errors

| Error | When |
| --- | --- |
| `ZeroOwner`, `ZeroAgent`, `AgentIsOwner` | bad policy parties |
| `ValidUntilInPast` | policy expiry not in the future |
| `TooManyPayees`, `ZeroPayee`, `PayeeIsOwner`, `PayeeIsGuard`, `DuplicatePayee`, `ZeroDailyCap`, `BadLabelLength` | bad payee rules |
| `WrongMemo` | the owner signed a different policy |
| `NativeTxAlreadyUsed` | a policy proof replayed |
| `CallerNotOwner` | intent or note names another owner than the calling account |
| `NoPolicy`, `PolicyExpired` | no live policy for (owner, agent) |
| `ZeroAmount`, `ValueMismatch`, `IntentExpired`, `BadPurposeLength` | bad intent |
| `PayeeNotAllowed` | payee not in the current policy |
| `DailyCapExceeded` | per-payee daily limit reached |
| `IntentAlreadyUsed`, `RefAlreadyPaid`, `NoteAlreadyPosted` | replays |
| `TransferFailed` | the payee refused the value |
| `BadNoteLength` | note text length |
| `InvalidSignatureLength`, `PqcKeyNotRegistered`, `UnsupportedKeyAlgorithm`, `UnexpectedPqcKey`, `InvalidPqcSignature` | ML-DSA-87 checks |
| `PqcPrecompileUnavailable` | precompile missing or answering malformed data (fails closed) |
| `ReentrantCall`, `InvalidNativeChainId` | guard / constructor |

## Gas

Measured in the Hardhat tests with precompile doubles, QoreGuard's own cost: `setPolicy`
with 2 payees ~499k (first) / ~398k (update), 16 payees ~2.18M; `pay` ~304k–478k;
`postNote` ~311k–438k. On QoreChain the real precompile cost is added; the MCP server
signs `MsgExecuteEVM` with a 1.2M gas limit and the relayed envelope provisions 1.8M.
On diana, `setPolicy` with 2 payees used 557,167 gas.

## Tests

`pnpm --filter contracts test`: 78 tests, including real ML-DSA-87 signatures from
`@qorechain/qoresign` (the bytes the off-chain signer signs are byte-identical to what the
contract verifies), real hybrid-signed transactions for `setPolicy`, every revert path,
replay across versions, UTC day rollover, reentrancy by a malicious payee and failing
precompiles.
