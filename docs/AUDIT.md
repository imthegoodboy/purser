# Audits

Purser was reviewed twice before the v2 contract, by independent reviewers (separate AI
reviewer sessions given the code, not our conclusions): one on the contract and its chain
integration, one on the MCP server, core library and relayer. Neither found a way to move
funds past the chain's caps. Every finding below is fixed in v2 or documented with a reason.
The QoreChain QCAI audit (dashboard.qorechain.io/audit) is run on the flattened v2 source,
`docs/audit/Purser.flat.sol`; its reports are saved next to it.

## Contract and chain integration

| # | Severity | Finding | Fix (v2) |
| --- | --- | --- | --- |
| M1 | Medium | Invoice refs were first-come per payee: anyone could list a merchant as a payee and pay 1 wei with someone else's ref first, blocking the real payment and confusing merchants that only check the intent. | Refs are per payer: `paymentForRef(payee, owner, ref)`; the demo API checks the payer and amount. |
| M2 | Medium | Policy replay protection was keyed on the TxRaw hash, which includes the unverified classical signature; a relayer could vary it. Not a replay (the version is in the memo) but the recorded hash could point nowhere and confuse idempotency. | Replay key is `keccak256(signBytes)` — exactly what the owner's ML-DSA-87 key signed (`proofUsed`); the submitted hash is kept for information. |
| M3 | Medium | A signed policy that was never relayed stayed valid and could be switched on later, possibly over a newer intention at the same version. | Every policy carries a relay deadline (`relayBy`, the app sets now + 30 min); `setPolicy` refuses it afterwards (`ProofExpired`). |
| M4 | Medium | The agent's ML-DSA key signed free text through `sign_message` with the same QoreSign bytes as payments and notes. | Free-text signing refuses the `purser:`/`qoreguard:` prefixes; payment intents now live at most 1 hour (`DeadlineTooFar`) and are bound to the policy version (`StaleIntent`). |
| L1 | Low | Clients sign bytes returned by the RPC (policy memo). | Memos are computed by the contract's view and shown in plain words before signing; the CLI and relayer check the memo matches the requested policy. |
| L2 | Low | Intents survived policy changes. | `PaymentIntent.version` must equal the current policy version. |
| L3 | Low | A fixed UTC day allows up to twice a daily cap around midnight. | Documented; the per-agent daily cap, the budget and the payments-per-day limit bound it further. |
| L4 | Low | A compromised agent could put itself on its own payee list. | `PayeeIsAgent`. |
| L5 | Low | Some `HybridTx` varint reads were bounded by the buffer, not the enclosing message (failed with a Panic instead of `MalformedTx`). | Every read is bounded by its message; malformed input reverts with `MalformedTx` (tests added). |
| L6 | Low | The relayer's gas could be drained by throwaway PQC accounts. | Relayer refuses owners whose policy changed in the last minute, owners with many agents, and stops below a balance floor; it checks the transaction exists before waiting. |
| L7 | Low | Notes move no value, so chain caps never limit them. | Notes now come from the agent's own scoped EVM window, which caps its transactions and value. |
| I | Info | Floating pragma, assembly, low-level calls, shadowed return names, uninitialised locals. | Pragma pinned to 0.8.28; intentional patterns annotated with reasons; names and locals fixed. |

## MCP server, core library, relayer

| # | Severity | Finding | Fix |
| --- | --- | --- | --- |
| H1 | High | `sign_message` could produce valid payment/note signatures (same as M4). | Domain separation in `signText`; the tool is no longer marked read-only. |
| H2 | High | Concurrent tool calls raced on the session key's nonce, burning a nonce and fees and reporting a false refusal. | Executions are serialised per agent, the nonce is tracked locally, a clash is retried once. |
| H3 | High | Unclear outcomes were reported as failures (timeouts, missing results), which could make an agent pay twice; a failed fetch after paying looked like a failure. | Outcomes are confirmed on chain (`intentUsed`); timeouts are reported as *not confirmed, check before retrying*; `fetch_paid` always reports the payment once money moved. |
| H4 | High | Owner instructions dropped out of the query once the agent was busy (session-key executions also emit `message.sender=<owner>`). | Query filters `message.action='/cosmos.bank.v1beta1.MsgSend'`. |
| M1 | Medium | `fetch_paid`: SSRF to local addresses, unbounded downloads, web content returned as if trusted, purpose cut by characters. | Private/loopback/link-local targets refused on every redirect hop; 200 KB streamed cap; content wrapped as untrusted; byte-safe purpose; payee must be a 0x address. |
| M2 | Medium | Every native tx paid 900k gas (dead simulation code); low-fee warning too late. | Realistic defaults (a hybrid MsgSend uses ~190k); warnings from the real per-action cost, with actions left. |
| M3 | Medium | Relayer abuse (see L6). | Stateless throttles that work across serverless instances. |
| M4 | Medium | Fresh-clone problems: paths with spaces, build without type-check, README install steps. | `fileURLToPath`, `tsc --noEmit` before bundling, filtered install, corepack note. |
| M5 | Medium | A transient REST error while linking could wipe the owner's other spending rules. | Only a 404 means "no rules"; other errors stop the update. |
| L | Low | Sequence retries without backoff; non-atomic key file writes; misc docs. | Backoff; atomic writes with no-overwrite on init; docs corrected. |

## Rules check (Build Before Q-Day)

A third review compared the project with every page of build.qorechain.io. It led to: the
agent's own scoped EVM window as a first-class feature (a track requirement), a
payments-per-day limit, credits and the scaffold command in the README, removal of an
unused kit dependency, and the rename from QoreGuard to Purser (three other projects in the
track were called QoreGuard).
