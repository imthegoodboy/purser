# AI usage

Purser was built by a solo developer working with **Claude Code** (Anthropic's coding
agent, model Claude Opus 5.5) as an AI pair programmer. This file records what the AI did,
what the person did, and how the AI's output was checked.

## What the AI did

- **Research.** Read the QoreChain docs and the type definitions of `@qorechain/sdk`,
  `@qorechain/qoresign`, `@qorechain/evm` and the official workshop agent to learn what the
  chain really enforces: `x/abstractaccount` session keys, spending rules with
  `allowed_evm_calls`, `MsgExecuteEVM`, the QoreSign message format and the `pqcVerify` /
  `pqcKeyStatus` precompiles.
- **Live checks before design.** Before writing product code it proved on the diana testnet
  that a linked ed25519 key can pay through `MsgExecuteCosmos` and `MsgExecuteEVM` from a
  PQC-protected account, that the chain refuses an over-limit payment, and that the
  `pqcVerify` precompile verifies a QoreSign ML-DSA-87 signature.
- **Architecture.** Designed the three locks (chain session key, owner's ML-DSA-87 payee
  policy verified on chain, agent's ML-DSA-87 intent signature) and the two authenticated
  message channels between owner and agent.
- **Code.** Wrote the core TypeScript library, the MCP server and CLI, the Solidity contract
  and its tests, the dashboard and its serverless relayer. The work ran in parallel: the
  lead session built the core library and MCP server while two helper agents built the
  contract (in a `feat/contracts` git worktree) and the dashboard (in `feat/web`), each
  against a written spec (`docs/ARCHITECTURE.md`, `contracts/contracts/IPurser.sol`).
- **Audits.** Independent reviewer sessions audited the contract, the MCP server/core/relayer
  and the project against every page of the fest rules; all findings were fixed or
  documented ([docs/AUDIT.md](docs/AUDIT.md)).
- **Testing.** 115 contract tests, core unit tests, MCP protocol tests with the official MCP
  client over stdio and Streamable HTTP, the MCP Inspector, a 25-step live end-to-end run on
  the testnet, browser tests of the owner app with the QoreX test double, and an unscripted
  Claude Code session using the MCP server.

## What the person did

- Chose the track and the idea from a shortlist, and set the quality bar: production
  ready, everything on chain, no mock data, privacy, a normal professional UI.
- Set up the QoreX wallet on testnet and funded the deployer account.
- Tested the owner flow with a real QoreX wallet (the payee policy signed in QoreX was
  verified on chain), decided the rename to Purser, chose the extra features, reviewed the
  result, runs the QCAI audit on the QoreChain dashboard and submits the project.

## How the AI's output was verified

- Every claim about what the chain enforces was observed on chain first (transaction links
  in the README).
- The end-to-end script asserts balances and refusals against the live testnet; it fails if
  any lock lets a payment through that it should stop.
- Contract tests check that the bytes the off-chain signer signs are byte-identical to what
  the contract verifies.
- Secrets (mnemonics, keys) stay in git-ignored files and were scanned for before every
  commit.
