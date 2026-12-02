# Threat model

QoreGuard assumes the agent can be wrong, tricked or taken over, and that classical
signatures will one day be forgeable. It keeps the owner's money safe anyway by putting
every limit where the agent cannot reach it.

## Assets

- The owner's QOR on their QoreChain account.
- The integrity of instructions between the owner and the agent.

## Who can do what

| Attacker | What they get | What stops them |
| --- | --- | --- |
| Prompt injection (a web page or email tells the agent to pay someone) | The agent's attention | The agent may pay only payees the owner signed into the policy; owner instructions come only from ML-DSA-87-signed transactions (`read_owner_messages`), and the MCP instructions tell the agent to treat everything else as data. |
| A compromised agent machine (both agent keys stolen) | The session key and the agent identity | Per-payment and daily caps and the expiry are enforced by QoreChain; payees and per-payee daily caps by the contract. Worst case is bounded by the smallest of these. The owner revokes the session key with one hybrid-signed message. |
| A modified MCP server that skips its own checks | Nothing more | The MCP checks are only for clear errors. The e2e run sends payments with `skipChecks` and the chain and contract still refuse them. |
| A quantum computer forging the ed25519 session key | Ability to authorise `MsgExecuteEVM` from the owner's account | The key may call only QoreGuard's `pay` and `postNote` (`allowed_evm_calls`), no `send` permission. `pay` also needs the agent identity's ML-DSA-87 signature over the exact intent, verified with `pqcVerify`. A forged classical signature alone moves nothing. |
| A quantum computer forging secp256k1 | Classical half of hybrid signatures | QoreChain requires the ML-DSA-87 half for every transaction of a PQC account, and the contract verifies ML-DSA-87 for the owner's policy and the agent's intents. |
| The relayer (dashboard backend) | The owner's signed policy transaction | It can only submit it or not. The contract verifies the owner's ML-DSA-87 signature over a memo that commits to the exact policy, version, contract and chain, and each signed transaction works once. |
| A malicious payee | A payment | No reentrancy (checks-effects-interactions plus a guard), the contract keeps no ether, and a payee contract that reverts only fails its own payment. |

## Replay

- Owner policy: the memo commits to the contract address, EVM chain id, owner, agent and
  the next version number; each native transaction hash is accepted once.
- Agent intents and notes: the signed message commits to the contract, chain, owner, agent,
  payee, amount, reference, deadline and a random salt; each id is accepted once, and a
  reference is paid at most once per payee.
- Session key executions carry the chain's per-key nonce, which a refused execution also
  consumes.

## Honest limits

- The ed25519 session key is classical. Its power is limited as described above, but the
  chain's spending caps still count a forged execution's attempt against the nonce. A
  post-quantum session-key scheme in `x/abstractaccount` would remove this.
- The agent's two keys sit in one file (`~/.qoreguard/agent.json`, mode 0600). Anyone who
  can read that file can act as the agent within the limits.
- Today's spending shown by the MCP server and the dashboard counts payments made through
  QoreGuard; the chain's daily cap counts everything the account's session keys move.
- Testnet only.
