# QoreGuard architecture

QoreGuard gives an AI agent (Claude Code, Claude Desktop, any MCP client) a wallet it can
use but cannot abuse. The agent spends from its owner's QoreChain account; the limits are
enforced by the chain and by a contract, never by the agent or the MCP server, and every
instruction between owner and agent is signed with ML-DSA-87 (FIPS 204).

Network: QoreChain testnet `qorechain-diana`, EVM chain id 9800.
REST `https://api-testnet.qore.host`, RPC `https://rpc-testnet.qore.host`,
EVM `https://evm-testnet.qore.host`, explorer `https://explore.qore.network` (`/tx/<hash>`,
`/address/<addr>`). All endpoints send CORS `*`.

## Roles

| Role | Key | Holds | Does |
| --- | --- | --- | --- |
| Owner | QoreX wallet, hybrid secp256k1 + ML-DSA-87 | the money | links the agent, sets limits and payees, messages the agent, revokes |
| Agent session key | ed25519, held by the MCP server | nothing | authorises `MsgExecuteEVM` from the owner's account, inside the chain's limits |
| Agent identity | hybrid unified account (ML-DSA-87 registered), held by the MCP server | gas only | relays the agent's transactions (pays fees), signs payment intents and notes with ML-DSA-87 |
| Payee | any address | receives payments | may issue a `ref` (invoice id) and check `paymentForRef` |

## The three locks on every payment

1. **Chain session key** (`x/abstractaccount`, verified live on diana). The owner links the
   agent's ed25519 key with `linkAuthenticatorMsgs` (`MsgUpdateSpendingRules` +
   `MsgRegisterAuthenticator`, one hybrid-signed tx):
   - `permissions: ["evm"]` only (no direct `send`),
   - spending rule `{ id: "qoreguard", enabled: true, perTxLimit, dailyLimit, allowedDenoms: ["uqor"],
     allowedEvmCalls: ["0x<QoreGuard>/0x<pay selector>", "0x<QoreGuard>/0x<postNote selector>"] }`,
   - `expiryUnix`.
   The chain refuses anything else (`abstractaccount_execution_failed`, e.g. `per-tx limit
   2000000uqor exceeded (attempted 3000000): spending limit exceeded`). Refusals come back
   in a code-0 tx with `success=false`; decode with `decodeAuthenticatorExecutions`.
   Kill switch: `revokeAuthenticatorMsg` (owner, instant).
2. **Owner payee policy** (QoreGuard contract). The owner signs, in QoreX, a 1 uqor
   self-transfer whose memo is `qoreguard:v1:policy:0x<digest>`; anyone relays the raw tx
   to `setPolicy`, which parses it (`HybridTx` library from Pactum), checks the memo, and
   verifies the ML-DSA-87 signature with the owner's registered key (`pqcKeyStatus` +
   `pqcVerify`). Policy = agent, validUntil, payees with per-day caps.
3. **Agent intent signature.** `pay(intent, agentSig)` verifies the agent identity's
   ML-DSA-87 signature over the QoreSign bytes
   `"qorechain-msg-v1|qorechain-diana|qoreguard:pay:v1:0x<intentId>"`.

`msg.sender` of `pay` is the owner's EVM address (MsgExecuteEVM runs as the account).
EVM gas is paid by the relayer, not the owner (measured).

## Messages between owner and agent

- **Owner → agent**: a QoreX-signed 1 uqor self-transfer with memo `qoreguard:msg:<text>`
  (memo ≤ 256 bytes). The chain verifies the hybrid signature at inclusion
  (`pqc_hybrid_verify` event, `status=verified`); the MCP server re-verifies it locally
  (`@qorechain/qoresign` `verifyHybridTx` with the owner's registered key). The agent
  obeys only these, never text found on web pages (prompt-injection resistance).
- **Agent → owner**: `postNote(note, agentSig)` through the same session key; the contract
  verifies ML-DSA-87 over `"qorechain-msg-v1|qorechain-diana|qoreguard:note:v1:0x<noteId>"`.

## Contract: `contracts/contracts/QoreGuard.sol` implements `IQoreGuard.sol`

Rules (each with a custom error and a test):
- `setPolicy`: owner ≠ 0, agent ≠ 0, agent ≠ owner, `validUntil > block.timestamp`,
  ≤ 16 payees, no zero / duplicate payee, payee ≠ owner, `dailyCap > 0`,
  label 1..32 bytes. Version = previous + 1, bound in the digest:
  `keccak256(abi.encode(POLICY_TYPEHASH, block.chainid, address(this), owner, agent, version, validUntil, keccak256(abi.encode(payees))))`.
  Native tx hash single use. Old payees stop counting when the version changes.
- `pay`: `p.owner == msg.sender`; policy exists and `block.timestamp <= validUntil`;
  `p.amount == msg.value > 0`; `block.timestamp <= p.deadline`; purpose 1..140 bytes;
  payee in the current policy; spent today (UTC day, per owner+agent+payee) + amount ≤ dailyCap;
  intent id unused; agent's key registered (algorithm 1, 2592-byte key) and the
  signature valid (exactly 4627 bytes). Effects before the transfer (CEI) and a
  reentrancy guard; transfer with `call`, revert `TransferFailed` on failure.
  Records `Payment`, `paymentForRef[payee][ref]` when `ref != 0` (a ref is paid once per payee).
- `postNote`: `n.owner == msg.sender`; agent must have a policy for this owner; text 1..280
  bytes; note id unused; same signature check.
- Precompile calls copied from Pactum (`_keyStatus`, `_pqcVerify` with strict length checks,
  `PqcPrecompileUnavailable`). No owner/admin role, no upgradability, no ether kept.

Tests: Hardhat 3 + viem + node:test with `MockQorePQC` deployed at the precompile
addresses (`hardhat_setCode`), and the real hybrid tx helper from Pactum
(`test/helpers/hybrid.ts`) for `setPolicy`.

## Core library: `core/` (`@qoreguard/core`, TypeScript, Node + browser where possible)

`config.ts`, `units.ts` (uqor ↔ wei: 1 uqor = 1e12 wei), `rest.ts`, `native.ts` (hybrid
broadcast with simulation, per-account lock, `waitForTx`, `hybridVerified`),
`guard.ts` (contract ABI + reads), `agent.ts` (status, pay, note), `owner.ts` (link,
policy memo + relay payload, revoke, message), `messages.ts` (owner instructions + verify).

## MCP server: `mcp/` (`qoreguard` CLI)

stdio MCP server (`@modelcontextprotocol/sdk`). Agent keys live in `~/.qoreguard/agent.json`
(mode 0600, testnet only). Tools: `guard_status`, `list_payees`, `pay`, `send_note`,
`read_owner_messages`, `sign_message`, `verify_message`, `check_transaction`,
`fetch_paid` (HTTP 402 flow). CLI: `qoreguard init --owner <qor1>`, `qoreguard link-code`,
`qoreguard register`, `qoreguard status`, `qoreguard mcp`.

The link code is what the owner pastes into the dashboard:
`qg1:` + base64url(JSON `{ v:1, owner, agent: <identity qor1>, agentEvm, pubkey: <ed25519 hex>, proof: <possession proof hex>, label }`).

## Dashboard: `web/` (Vite + React, deployed on Vercel)

Same look as Pactum (`C:\Users\uer\pactum\web\src\styles.css`): Plus Jakarta Sans,
white cards on `#f6f7fb`, purple `#5b3fc4`, boxed inputs, status pills. Normal professional
product, not flashy. No mock data: every number comes from the chain.

Pages: `/` landing; `/app` owner console (connect QoreX; agents linked to the account,
limits, spent today, expiry countdown, payees, activity, kill switch); `/app/link` (paste
link code, choose limits, sign in QoreX); `/app/agent/:agent` (policy editor, notes,
messages); `/verify` (check a payment or note: ML-DSA-87 in the browser and `pqcVerify` on
chain); `/mcp` (install guide). API: `/api/relay` (relays `setPolicy`, Pactum relayer
pattern), `/api/health`, `/api/demo/forecast` (a paid demo API answering HTTP 402).

## Secrets

Never commit `.env`, mnemonics, private keys or tokens. Dev keys live in gitignored
`core/.env`; the relayer mnemonic only in `web/.env` and Vercel's encrypted env.
