import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { getAddress, isAddress, type Address } from "viem";
import { ActivityFeed } from "../components/Activity";
import { agentTitle } from "../components/AgentCard";
import { Empty, Hash, ICONS, Note, NotDeployed, Pill, Skeleton } from "../components/Bits";
import { OwnerGate, ReadOnlyBanner, useOwner, type Owner } from "../components/Owner";
import { PolicyEditor } from "../components/PolicyEditor";
import { evmToQor } from "../lib/address";
import { buildAgentViews, fetchOwnerChainState, STATUS_TEXT, STATUS_TONE } from "../lib/agents";
import { waitForNativeTx } from "../lib/chain";
import { explorerAddress, explorerTx, GUARD, NETWORK } from "../lib/config";
import { errorText, formatDateTime, formatWei, fromUnix } from "../lib/format";
import { messageBytesLeft, messageMemo } from "../lib/messages";
import { assertAccount, signMemo, WalletError } from "../lib/qorex";

export function AgentPage() {
  const { agent: param } = useParams();
  const { owner, readOnly, connected, viewParam } = useOwner();
  const agent = param && isAddress(param, { strict: false }) ? getAddress(param) : undefined;
  const back = viewParam ? `/app?address=${viewParam}` : "/app";

  return (
    <div className="wrap page">
      <header className="page-head">
        <div className="crumbs">
          <Link to={back}>Console</Link>
          <span aria-hidden>/</span>
          <span>Agent</span>
        </div>
      </header>
      {!agent ? (
        <div className="card">
          <Empty icon={ICONS.alert} title="That is not an agent address">
            <Link to={back}>Back to the console</Link>
          </Empty>
        </div>
      ) : !owner ? (
        <OwnerGate reason="Connect QoreX with the account this agent spends from." />
      ) : (
        <AgentDetail owner={owner} agent={agent} readOnly={readOnly} connected={connected} />
      )}
    </div>
  );
}

function AgentDetail({ owner, agent, readOnly, connected }: { owner: Owner; agent: Address; readOnly: boolean; connected?: Owner }) {
  const qc = useQueryClient();
  const view = useQuery({
    queryKey: ["agent", owner.address, agent],
    queryFn: async () => {
      const state = await fetchOwnerChainState(owner.address);
      const views = await buildAgentViews(owner.evm, state);
      return views.find((v) => v.agent === agent) ?? null;
    },
  });
  const v = view.data;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["agent", owner.address, agent] });
    void qc.invalidateQueries({ queryKey: ["activity", owner.address] });
    void qc.invalidateQueries({ queryKey: ["owner-chain", owner.address] });
  };

  return (
    <div className="stack-lg">
      {readOnly && <ReadOnlyBanner owner={owner} connected={connected} />}
      <div className="row between" style={{ alignItems: "flex-start" }}>
        <div className="stack-sm">
          <h1 className="title">{v ? agentTitle(v) : view.isLoading ? <Skeleton width={220} height={32} /> : `Agent ${agent.slice(0, 6)}…${agent.slice(-4)}`}</h1>
          <span className="small muted">
            Identity <Hash value={evmToQor(agent)} href={explorerAddress(agent)} short />
          </span>
        </div>
        {v && <Pill tone={STATUS_TONE[v.status]}>{STATUS_TEXT[v.status]}</Pill>}
      </div>
      {view.isError && <Note tone="bad">Could not read this agent from QoreChain: {errorText(view.error)}</Note>}
      {view.data === null && (
        <Note tone="warn">
          No session key or policy for this agent was found on {owner.address === connected?.address ? "your account" : "this account"}. You can still
          set a policy; the agent also needs a linked session key (<Link to="/app/link">link it</Link>).
        </Note>
      )}
      <NotDeployed what="Payee policies live in it, so they cannot be read or saved yet." />

      <div className="app-grid">
        <div className="stack-lg">
          <section className="card form-card" aria-labelledby="policy-title">
            <div className="card-head" style={{ marginBottom: 0 }}>
              <h2 className="card-title" id="policy-title">
                Payee policy
              </h2>
              {v?.policy && (
                <span className="xs faint">
                  Version {v.policy.version.toString()}, signed {formatDateTime(fromUnix(v.policy.updatedAt))}
                  {v.policy.nativeTx !== `0x${"0".repeat(64)}` && (
                    <>
                      {" · "}
                      <a href={explorerTx(v.policy.nativeTx.slice(2).toUpperCase())} target="_blank" rel="noreferrer">
                        your signature
                      </a>
                    </>
                  )}
                </span>
              )}
            </div>
            <p className="small muted">
              Who this agent may pay and how much each may receive per UTC day. Saving replaces the whole policy. The contract checks your
              ML-DSA-87 signature before storing it.
            </p>
            {view.isLoading ? (
              <Skeleton height={120} />
            ) : readOnly ? (
              v && v.payees.length > 0 ? (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Payee</th>
                        <th className="right">Paid today</th>
                        <th className="right">Daily cap</th>
                      </tr>
                    </thead>
                    <tbody>
                      {v.payees.map((p) => (
                        <tr key={p.payee}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{p.label}</div>
                            <span className="hash">{p.payee}</span>
                          </td>
                          <td className="right num">{formatWei(p.spentToday)}</td>
                          <td className="right num">{formatWei(p.dailyCap)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="small muted">{GUARD.address ? "No payees: this agent cannot pay anyone." : "Shown once the contract is deployed."}</p>
              )
            ) : (
              <PolicyEditor
                key={v?.policy?.version.toString() ?? "none"}
                owner={owner.address}
                ownerEvm={owner.evm}
                agent={agent}
                current={v?.payees ?? []}
                currentValidUntil={v?.policy?.validUntil}
                onSaved={refresh}
              />
            )}
          </section>

          <ActivityFeed
            owner={owner.address}
            ownerEvm={owner.evm}
            agent={agent}
            names={v ? { [agent]: agentTitle(v) } : undefined}
            payeeLabels={Object.fromEntries((v?.payees ?? []).map((p) => [p.payee, p.label]))}
            title="Payments, notes and messages"
          />
        </div>

        <aside className="stack-lg">
          <MessageBox owner={owner.address} readOnly={readOnly} />
          {v?.activeKey && (
            <section className="card stack-sm">
              <h2 className="card-title">Session key</h2>
              <dl className="kv" style={{ gridTemplateColumns: "1fr" }}>
                <dt>Key (ed25519)</dt>
                <dd>
                  <Hash value={v.activeKey.pubkeyHex} short />
                </dd>
                <dt>Expires</dt>
                <dd>{formatDateTime(fromUnix(v.activeKey.expiryUnix))}</dd>
                <dt>Permissions</dt>
                <dd>{v.activeKey.permissions.join(", ")}</dd>
              </dl>
              <Link className="small" to="/app">
                Revoke from the console
              </Link>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

/** Owner → agent message: a QoreX-signed 1 uqor transfer to yourself with memo `qoreguard:msg:<text>`. */
function MessageBox({ owner, readOnly }: { owner: string; readOnly: boolean }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [state, setState] = useState<{ phase: "idle" | "wallet" | "including" | "done" | "failed"; error?: string; code?: string; txHash?: string }>({ phase: "idle" });
  const left = messageBytesLeft(text.trim());
  const busy = state.phase === "wallet" || state.phase === "including";
  const tooLong = left < 0;

  async function send() {
    const t = text.trim();
    if (!t || tooLong) return;
    setState({ phase: "wallet" });
    try {
      await assertAccount(owner);
      const { txHash } = await signMemo(owner, messageMemo(t));
      setState({ phase: "including", txHash });
      const tx = await waitForNativeTx(txHash, 60_000);
      if (tx.code !== 0) throw new Error(`QoreChain refused the message (code ${tx.code}).`);
      setState({ phase: "done", txHash });
      setText("");
      // The REST index can lag the RPC by a block or two.
      setTimeout(() => void qc.invalidateQueries({ queryKey: ["messages", owner] }), 2500);
    } catch (err) {
      setState({ phase: "failed", error: errorText(err), code: err instanceof WalletError ? err.code : undefined });
    }
  }

  return (
    <section className="card stack" id="messages" aria-labelledby="message-title">
      <h2 className="card-title" id="message-title">
        Message your agents
      </h2>
      <p className="small muted">
        Your agents act only on instructions signed by you. QoreX signs this with your ML-DSA-87 key; the chain verifies it, and every agent on
        your account reads it with <code>read_owner_messages</code>.
      </p>
      {readOnly ? (
        <p className="small faint">Connect QoreX as this account to send messages.</p>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <div className="field">
            <label htmlFor="message">Message</label>
            <textarea
              id="message"
              className="input"
              rows={4}
              placeholder="Stop buying API credits until Monday."
              value={text}
              aria-invalid={tooLong}
              aria-describedby="message-count"
              onChange={(e) => setText(e.target.value)}
              disabled={busy}
            />
            <span className={tooLong ? "error" : "hint"} id="message-count">
              {tooLong ? `${-left} bytes too long` : `${left} bytes left`}
            </span>
          </div>
          <button className="btn" type="submit" disabled={busy || !text.trim() || tooLong}>
            {busy && <span className="spinner" aria-hidden />}
            {state.phase === "wallet" ? "Waiting for QoreX…" : state.phase === "including" ? "Sending…" : "Sign and send"}
          </button>
          {state.phase === "done" && state.txHash && (
            <Note tone="ok" role="status">
              <span>
                Sent and verified by the chain.{" "}
                <a href={explorerTx(state.txHash)} target="_blank" rel="noreferrer">
                  View transaction
                </a>
              </span>
            </Note>
          )}
          {state.phase === "failed" && (
            <Note tone="bad" role="alert">
              <span>{state.error}</span>
              {state.code === "INSUFFICIENT_FUNDS" && (
                <a href={NETWORK.faucet} target="_blank" rel="noreferrer">
                  Get free test QOR from the faucet
                </a>
              )}
            </Note>
          )}
        </form>
      )}
    </section>
  );
}
