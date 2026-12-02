# Purser contracts

Hardhat 3 + viem project (scaffolded with `create-qorechain-dapp@0.14.0 --template hardhat`).

| File | What |
| --- | --- |
| `contracts/Purser.sol` | The Purser contract: owner policies authorised by a QoreX-signed native transaction (ML-DSA-87, verified with the `pqcKeyStatus`/`pqcVerify` precompiles), agent payments, notes and approval requests authorised by the agent's ML-DSA-87 key, per-payee/per-agent/budget/count limits, approvals of large payments. |
| `contracts/IPurser.sol` | Its interface (structs, events, functions). |
| `contracts/HybridTx.sol` | Parses a hybrid-signed QoreChain transaction from calldata: memo, the ML-DSA-87 signature in TxBody extension field 1023, the hybrid sign bytes v2 and the TxRaw hash. Every read is bounded; malformed input reverts `MalformedTx`. |
| `contracts/test/*.sol` | Precompile doubles and a HybridTx harness for tests. |
| `test/Purser.ts`, `test/HybridTx.ts` | 115 tests, incl. real ML-DSA-87 signatures from `@qorechain/qoresign` and real hybrid-signed transactions. |
| `scripts/deploy.ts` | Deploys to `qorechain-diana`, writes `deployments/qorechain-diana.json` and the generated ABI modules for `core` and `web`. |

```sh
pnpm test                 # 115 tests
pnpm window open          # the deployer needs a live EVM window (PRIVATE_KEY + QORE_MNEMONIC in .env)
pnpm deploy:testnet
pnpm abi                  # regenerate core/src/generated/purser.ts and web/src/generated/purser.ts
```

Deployed: `Purser` v2 at `0x4E7ef853B02Dc7b8Ce4656f51fF5397B22e66637` (block 11,135,035).
Details: [../docs/CONTRACT.md](../docs/CONTRACT.md). The flattened source for audits is
[../docs/audit/Purser.flat.sol](../docs/audit/Purser.flat.sol).
