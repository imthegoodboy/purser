import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Hash, Note, NotDeployed } from "../components/Bits";
import { evmToQor } from "../lib/address";
import { explorerAddress, explorerTx, GUARD, NETWORK } from "../lib/config";
import { errorText, formatDateTime, formatWei, fromUnix } from "../lib/format";
import { verifyInput, type Verification } from "../lib/verify";

const TICK: Record<string, string> = { pass: "✓", fail: "✕", note: "i" };
const ZERO = `0x${"0".repeat(64)}`;

export function Verify() {
  const [params, setParams] = useSearchParams();
  const [input, setInput] = useState(params.get("q") ?? "");
  const [state, setState] = useState<{ status: "idle" | "running" | "done" | "error"; v?: Verification; error?: string }>({ status: "idle" });

  async function run(q: string) {
    if (!q.trim()) return;
    setParams({ q: q.trim() }, { replace: true });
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

  return (
    <div className="wrap narrow page">
      <header className="page-head">
        <h1 className="title">Verify a payment or note</h1>
        <p className="lede">
          Paste a QoreChain transaction hash, an EVM transaction hash or a payment id. Your browser re-checks the agent’s ML-DSA-87 signature
          with FIPS 204 code, and asks QoreChain’s pqcVerify precompile to check it too.
        </p>
      </header>

      <div className="stack-lg">
        <NotDeployed what="Verification reads payments and notes from it." />
        <form
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault();
            void run(input);
          }}
        >
          <div className="field">
            <label htmlFor="verify-input">Transaction hash or payment id</label>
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
            <span className="hint">Nothing is uploaded: the checks run in this browser against public chain data.</span>
          </div>
        </form>

        {state.status === "running" && (
          <div className="card row small muted" aria-live="polite">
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
            <div className={`note ${v.ok ? "ok" : "bad"}`} role="status">
              <div className="note-body">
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
              </div>
            </div>

            {(intent || note || v.recordOnly) && (
              <section className="card stack">
                <h2 className="card-title">{note ? "Note" : "Payment"}</h2>
                <dl className="kv">
                  {intent && (
                    <>
                      <dt>Amount</dt>
                      <dd style={{ fontWeight: 700 }}>{formatWei(intent.amount)}</dd>
                      <dt>Purpose</dt>
                      <dd>{intent.purpose}</dd>
                      <dt>Payee</dt>
                      <dd>
                        <Hash value={intent.payee} href={explorerAddress(intent.payee)} />
                      </dd>
                    </>
                  )}
                  {v.recordOnly && (
                    <>
                      <dt>Amount</dt>
                      <dd style={{ fontWeight: 700 }}>{formatWei(v.recordOnly.amount)}</dd>
                      <dt>Purpose</dt>
                      <dd>{v.recordOnly.purpose}</dd>
                      <dt>Payee</dt>
                      <dd>
                        <Hash value={v.recordOnly.payee} href={explorerAddress(v.recordOnly.payee)} />
                      </dd>
                    </>
                  )}
                  {note && (
                    <>
                      <dt>Text</dt>
                      <dd>{note.text}</dd>
                    </>
                  )}
                  <dt>Owner</dt>
                  <dd>
                    {(() => {
                      const o = intent?.owner ?? note?.owner ?? v.recordOnly?.owner;
                      return o ? <Hash value={evmToQor(o)} href={explorerAddress(o)} /> : null;
                    })()}
                  </dd>
                  <dt>Agent</dt>
                  <dd>
                    {(() => {
                      const a = intent?.agent ?? note?.agent ?? v.recordOnly?.agent;
                      return a ? <Hash value={evmToQor(a)} href={explorerAddress(a)} /> : null;
                    })()}
                  </dd>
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
                  {(v.found?.nativeTx || v.found?.evmTx || v.recordOnly) && (
                    <>
                      <dt>Transaction</dt>
                      <dd>
                        {(() => {
                          const t = v.found?.nativeTx ?? v.found?.evmTx ?? v.recordOnly!.evmTx;
                          return (
                            <a className="hash" href={explorerTx(t)} target="_blank" rel="noreferrer">
                              {t.slice(0, 18)}…{t.slice(-6)}
                            </a>
                          );
                        })()}
                        {v.found?.time && <span className="faint xs"> · {formatDateTime(v.found.time)}</span>}
                      </dd>
                    </>
                  )}
                </dl>
              </section>
            )}

            <section className="card stack">
              <h2 className="card-title">Checks</h2>
              <ul className="checks" aria-live="polite">
                {v.checks.map((c, i) => (
                  <li key={c.key} className={`check ${c.state === "note" ? "info" : c.state}`} style={{ animationDelay: `${i * 90}ms` }}>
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
            </section>
          </>
        )}

        <section className="card stack-sm">
          <h2 className="subheading">What is checked</h2>
          <ul className="small muted" style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 6 }}>
            <li>The QoreGuard contract recorded the payment (its id is marked as paid).</li>
            <li>The agent identity has an ML-DSA-87 key registered on QoreChain ({NETWORK.nativeChainId}).</li>
            <li>The agent’s signature over the exact payment text verifies in this browser (FIPS 204), and with the pqcVerify precompile.</li>
          </ul>
        </section>
      </div>
    </div>
  );
}
