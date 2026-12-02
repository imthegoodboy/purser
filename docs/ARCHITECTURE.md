# Purser architecture

Purser gives an AI agent (Claude Code, Claude Desktop, Cursor, any MCP client) a wallet it
can use but cannot abuse. The agent spends from its owner's QoreChain account; the limits
are enforced by the chain and by a contract, never by the agent or the MCP server, and
every instruction between owner and agent is signed with ML-DSA-87 (FIPS 204).

Network: QoreChain testnet `qorechain-diana`, EVM chain id 9800. REST
`https://api-testnet.qore.host`, RPC `https://rpc-testnet.qore.host`, EVM
`https://evm-testnet.qore.host`, explorer `https://explore.qore.network`.
Contract: `Purser` v2 at `0x4E7ef853B02Dc7b8Ce4656f51fF5397B22e66637` (v1, named QoreGuard,
at `0xA279D4c67483cc04497E9A88834c9AF7614f91D5`).

## Roles

| Role | Key | Holds | Does |
| --- | --- | --- | --- |
| Owner | QoreX wallet or SDK account, hybrid secp256k1 + ML-DSA-87 | the money | links the agent, sets payees and limits, approves big payments, messages the agent, revokes |
| Agent session key | ed25519, in the MCP server's key file | nothing | authorises `MsgExecuteEVM` from the owner's account to `Purser.pay`, inside the chain's caps |
| Agent identity | hybrid account with a registered ML-DSA-87 key | gas only | relays the agent's transactions, signs intents, notes and approval requests with ML-DSA-87, owns the agent's scoped EVM window |
| Payee | any address | receives payments | may issue an invoice `ref` and check `paymentForRef(payee, owner, ref)` |

## Locks on every payment

1. **Chain session key** (`x/abstractaccount`). Linked by the owner with
   `linkAuthenticatorMsgs` (`MsgUpdateSpendingRules` + `MsgRegisterAuthenticator` in one
   hybrid-signed tx): `permissions: ["evm"]`, spending rule `purser` = per-tx cap, daily
   cap, `allowedDenoms: ["uqor"]`, `allowed_evm_calls: ["0x<Purser>/0x<pay>"]`, expiry.
   Other rules on the account are kept after Purser's (the chain applies the first enabled
   rule). Refusals come back in a code-0 tx with `success=false`
   (`decodeAuthenticatorExecutions`). Revoke = `MsgRevokeAuthenticator`.
2. **Owner policy** (contract). The owner signs a 1 uqor self-transfer whose memo is
   `purser:v1:policy:0x<digest>`; anyone relays the raw tx to `setPolicy`, which parses it
   (`HybridTx`), checks the memo and the relay deadline, and verifies the ML-DSA-87
   signature with `pqcKeyStatus` + `pqcVerify`. The policy: payees with per-payee daily caps,
   validity, a per-agent daily cap across payees, a budget for the version, payments per
   day, and an approval threshold.
3. **Agent intent signature.** `pay(intent, sig)` verifies the agent identity's ML-DSA-87
   signature over `"qorechain-msg-v1|qorechain-diana|purser:pay:v1:0x<intentId>"`; the
   intent binds owner, agent, payee, amount, ref, policy version, deadline (≤ 1 h), salt,
   purpose.
4. **Human approval above the threshold.** The agent files
   `requestApproval(request, sig)` (ML-DSA-87 over `purser:request:v1:0x<id>`) from its own
   scoped window; the owner signs `purser:v1:approve:0x<id>` in QoreX; `approve` verifies it;
   the matching payment then goes through once.

`msg.sender` of `pay` is the owner's EVM address (MsgExecuteEVM runs as the account). EVM
gas is paid by the relayer (the agent identity), not the owner.

## The agent's own scoped EVM window

The agent identity opens an EVM window with `allowedTargets = [Purser]`, `maxTxs`,
`maxValue` (fees) and a block limit, and uses it for everything it sends as itself:
`postNote`, `requestApproval`, and delivering owner-signed policies and approvals
(`setPolicy`, `approve`, `decline` accept any sender; authority comes from the owner's
signature). EVM transactions are secp256k1-only, which is why the contract still verifies the
agent's ML-DSA-87 signature on notes and requests.

## Messages between owner and agent

- **Owner → agent**: QoreX-signed 1 uqor self-transfer with memo `purser:msg:<text>`. The
  chain verifies the hybrid signature at inclusion; the MCP server re-verifies it locally
  (`verifyHybridTx` with the registered key) and only returns transactions whose single
  message is a `MsgSend` from the owner.
- **Agent → owner**: `postNote` and `requestApproval`, ML-DSA-87-signed and verified by the
  contract.

## Packages

- `contracts/` — `Purser.sol`, `HybridTx.sol`, 115 tests, deploy script writing
  `core/src/generated/purser.ts` and `web/src/generated/purser.ts`.
- `core/` (`@purser/core`) — `native.ts` (hybrid broadcast, error classes), `agent.ts`
  (status, pay with on-chain outcome confirmation, approvals, window), `owner.ts`
  (link, limits, policy, approve/decline, revoke, message), `signer.ts` (QoreX-layout and
  SDK owner keys), `messages.ts`, `activity.ts` (session-key executions, alerts), `tx.ts`.
- `mcp/` (`purser-mcp`) — MCP server over stdio and Streamable HTTP, 11 tools, CLI `purser`.
  Keys in `~/.purser/agent.json` (0600, atomic writes).
- `web/` — owner app (Vite + React), Vercel functions: `/api/relay` (delivers owner-signed
  policies, approvals and declines), `/api/demo/forecast` (HTTP 402 paid API),
  `/api/health`.

## Link code

`pr1:` + base64url(JSON `{ v: 1, owner, agent, agentEvm, pubkey, proof, label }`) — the
session key, its possession proof for this owner, and the agent identity.
