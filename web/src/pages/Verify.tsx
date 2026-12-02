import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { PageHeader, SectionCard } from "../components/AppBits";
import { Hash, Note, NotDeployed } from "../components/Bits";
import { usePageMeta } from "../components/Meta";
import { evmToQor } from "../lib/address";
import { explorerAddress, explorerTx, GUARD, NETWORK } from "../lib/config";
import { errorText, formatDateTime, formatWei, fromUnix } from "../lib/format";
import { verifyInput, type Verification } from "../lib/verify";

const TICK: Record<string, string> = { pass: "✓", fail: "✕", note: "i" };
const ZERO = `0x${"0".repeat(64)}`;

export function Verify() {
  usePageMeta("Verify a payment", "Re-check any Purser payment or note: the agent’s ML-DSA-87 signature, verified in your browser and by QoreChain’s pqcVerify precompile.");
  const [params, setParams] = useSearchParams();
  const [input, setInput] = useState(params.get("q") ?? "");
  const [state, setState] = useState<{ status: "idle" | "running" | "done" | "error"; v?: Verification; error?: string }>({ status: "idle" });

  async function run(q: string) {
    if (!q.trim()) return;
    const next = new URLSearchParams(params);
    next.set("q", q.trim());
    setParams(next, { replace: true });
    setState({ status: "running" });
    try {
      setState({ status: "done", v: await verifyInput(q) });
    } catch (err) {
      setState({ status: "error", error: errorText(err) });
    }
  }

  useEffect(() => {
    const q = params.get("q");
    if (q && GUARD.address) void run(q);
    // run once for a shared link
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const v = state.v;
  const intent = v?.found?.intent;
  const note = v?.found?.note;
  const ownerAddr = intent?.owner ?? note?.owner ?? v?.recordOnly?.owner;
  const agentAddr = intent?.agent ?? note?.agent ?? v?.recordOnly?.agent;
  const txRef = v?.found?.nativeTx ?? v?.found?.evmTx ?? v?.recordOnly?.evmTx;

  return (
    <>
      <PageHeader
        title="Verify a payment or note"
        description="Paste a QoreChain transaction hash, an EVM transaction hash or a payment id. Your browser re-checks the agent’s ML-DSA-87 signature with FIPS 204 code and asks QoreChain’s pqcVerify precompile to check it too."
      />
      <div className="stack-lg" style={{ maxWidth: 860 }}>
        <NotDeployed what="Verification reads payments and notes from it." />
        <form
          className="card card-pad"
          onSubmit={(e) => {
            e.preventDefault();
            void run(input);
          }}
        >
          <div className="field">
            <label htmlFor="verify-input">Transaction hash, payment id or note id</label>
            <div className="input-row">
              <input
                id="verify-input"
                className="input mono"
                placeholder="0x… or a 64-character hash"
                value={input}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setInput(e.target.value)}
              />
              <button className="btn" type="submit" disabled={!GUARD.address || state.status === "running" || !input.trim()}>
                {state.status === "running" && <span className="spinner" aria-hidden />}
                Verify
              </button>
            </div>
            <span className="hint">Nothing is uploaded: the checks run in this browser against public chain data. No wallet needed.</span>
          </div>
        </form>

        {state.status === "running" && (
          <div className="card card-pad row small muted" aria-live="polite">
            <span className="spinner" aria-hidden /> Looking it up on QoreChain and checking the signature…
          </div>
        )}
        {state.status === "error" && (
          <Note tone="bad" role="alert">
            {state.error}
          </Note>
        )}

        {state.status === "done" && v && (
          <>
            <Note tone={v.ok ? "ok" : "bad"} role="status">
              <strong>{v.ok ? "Every check passed." : "Some checks failed."}</strong>
              <span>
                {intent
                  ? `A payment of ${formatWei(intent.amount)} signed by the agent.`
                  : note
                    ? "A note signed by the agent."
                    : v.recordOnly
                      ? `A payment of ${formatWei(v.recordOnly.amount)} recorded by the contract.`
                      : "A payment id recorded by the contract."}
              </span>
            </Note>

            {(intent || note || v.recordOnly) && (
              <SectionCard title={note ? "Note" : "Payment"}>
                <div className="card-body">
                  <dl className="kv">
                    {(intent || v.recordOnly) && (
                      <>
                        <dt>Amount</dt>
                        <dd className="strong">{formatWei((intent ?? v.recordOnly)!.amount)}</dd>
                        <dt>Purpose</dt>
                        <dd>{(intent ?? v.recordOnly)!.purpose}</dd>
                        <dt>Payee</dt>
                        <dd>
                          <Hash value={(intent ?? v.recordOnly)!.payee} href={explorerAddress((intent ?? v.recordOnly)!.payee)} short />
                        </dd>
                      </>
                    )}
                    {note && (
                      <>
                        <dt>Text</dt>
                        <dd>{note.text}</dd>
                      </>
                    )}
                    {ownerAddr && (
                      <>
                        <dt>Owner</dt>
                        <dd>
                          <Hash value={evmToQor(ownerAddr)} href={explorerAddress(ownerAddr)} short />
                        </dd>
                      </>
                    )}
                    {agentAddr && (
                      <>
                        <dt>Agent</dt>
                        <dd>
                          <Hash value={evmToQor(agentAddr)} href={explorerAddress(agentAddr)} short />
                        </dd>
                      </>
                    )}
                    {intent && intent.ref !== ZERO && (
                      <>
                        <dt>Invoice ref</dt>
                        <dd>
                          <Hash value={intent.ref} short />
                        </dd>
                      </>
                    )}
                    {intent && (
                      <>
                        <dt>Deadline</dt>
                        <dd>{formatDateTime(fromUnix(intent.deadline))}</dd>
                      </>
                    )}
                    {v.id && (
                      <>
                        <dt>{note ? "Note id" : "Payment id"}</dt>
                        <dd>
                          <Hash value={v.id} short />
                        </dd>
                      </>
                    )}
                    {txRef && (
                      <>
                        <dt>Transaction</dt>
                        <dd>
                          <a className="hash" href={explorerTx(txRef)} target="_blank" rel="noreferrer">
                            {txRef.slice(0, 18)}…{txRef.slice(-6)}
                          </a>
                          {v.found?.time && <span className="muted xs"> ({formatDateTime(v.found.time)})</span>}
                        </dd>
                      </>
                    )}
                  </dl>
                </div>
              </SectionCard>
            )}

            <SectionCard title="Checks">
              <div className="card-body stack">
                {v.signedText && (
                  <div className="stack-sm">
                    <span className="label">Text the agent signed</span>
                    <div className="signed-text">{v.signedText}</div>
                  </div>
                )}
                <ul className="checks" aria-live="polite">
                  {v.checks.map((c) => (
                    <li key={c.key} className={c.state === "note" ? "info" : c.state}>
                      <span className="tick" aria-hidden>
                        {TICK[c.state]}
                      </span>
                      <div>
                        <div className="check-title">{c.title}</div>
                        <div className="check-detail">{c.detail}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </SectionCard>
          </>
        )}

        <SectionCard title="What is checked">
          <div className="card-body">
            <ul className="checks">
              {[
                ["The contract recorded it", "Its id is marked as paid (or the note was stored)."],
                ["The agent’s key is on chain", `The agent identity has an ML-DSA-87 key registered on QoreChain (${NETWORK.nativeChainId}), read from the pqcKeyStatus precompile.`],
                ["The signature verifies twice", "The agent’s signature over the exact payment text verifies in this browser (FIPS 204) and with the pqcVerify precompile."],
              ].map(([t, d], i) => (
                <li key={t}>
                  <span className="tick" aria-hidden>
                    {i + 1}
                  </span>
                  <div>
                    <div className="check-title">{t}</div>
                    <div className="check-detail">{d}</div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </SectionCard>
      </div>
    </>
  );
}
