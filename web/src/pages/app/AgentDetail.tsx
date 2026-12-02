import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { getAddress, isAddress, type Address } from "viem";
import { agentTitle, PageHeader, SectionCard, When, type OwnerCtx } from "../../components/AppBits";
import { policyExtras, spentToday } from "../../components/AgentCard";
import { Empty, Hash, Icon, ICONS, LoadError, Meter, Note, NotDeployed, Pill, Skeleton, SkeletonList } from "../../components/Bits";
import { Composer } from "../../components/Composer";
import { usePageMeta } from "../../components/Meta";
import { useNow } from "../../components/Motion";
import { OwnerGate, ReadOnlyBanner, useAppHref, useOwner } from "../../components/Owner";
import { PolicyEditor } from "../../components/PolicyEditor";
import { RevokeButton } from "../../components/Revoke";
import { evmToQor } from "../../lib/address";
import { buildAgentViews, fetchOwnerChainState, STATUS_TEXT, STATUS_TONE } from "../../lib/agents";
import { explorerAddress, explorerTx, GUARD } from "../../lib/config";
import { formatCountdown, formatDateTime, formatQor, formatWei, fromUnix } from "../../lib/format";
import { useAllPayments, useChainState, useNotes, useRefreshOwner, useToday } from "../../lib/queries";

export function AgentDetail() {
  const { agent: param } = useParams();
  const { owner, readOnly, connected } = useOwner();
  const href = useAppHref();
  const agent = param && isAddress(param, { strict: false }) ? getAddress(param) : undefined;
  usePageMeta("Agent");

  if (!agent) {
    return (
      <>
        <PageHeader title="Agent not found" crumb={<Link to={href("/app/agents")}>Agents</Link>} />
        <div className="card">
          <Empty icon={ICONS.alert} title="That is not an agent address">
            <p>Agent pages are addressed by the agent identity’s 0x address.</p>
            <Link className="btn secondary sm" to={href("/app/agents")}>
              Back to agents
            </Link>
          </Empty>
        </div>
      </>
    );
  }
  if (!owner) {
    return (
      <>
        <PageHeader title="Agent" crumb={<Link to="/app/agents">Agents</Link>} />
        <OwnerGate reason="Connect QoreX with the account this agent spends from." />
      </>
    );
  }
  return <Detail owner={owner} agent={agent} readOnly={readOnly} connected={connected} />;
}

function Detail({ owner, agent, readOnly, connected }: OwnerCtx & { agent: Address }) {
  const href = useAppHref();
  const now = useNow(1000);
  const refreshOwner = useRefreshOwner(owner);
  const chain = useChainState(owner);
  const today = useToday(owner);
  const view = useQuery({
    queryKey: ["agent", owner.address, agent],
    queryFn: async () => {
      const state = await fetchOwnerChainState(owner.address);
      const views = await buildAgentViews(owner.evm, state);
      return views.find((v) => v.agent === agent) ?? null;
    },
    refetchInterval: 30_000,
  });
  const payments = useAllPayments(owner);
  const notes = useNotes(owner);
  const [revoked, setRevoked] = useState<string>();
  const v = view.data;
  const title = v ? agentTitle(v) : `Agent ${agent.slice(0, 6)}…${agent.slice(-4)}`;
  usePageMeta(title);
  const rule = chain.data?.activeRule;
  const key = v?.activeKey ?? v?.keys[0];
  const secondsLeft = key ? key.expiryUnix - Math.floor(now / 1000) : 0;
  const spent = v ? spentToday(v, today.data) : undefined;
  const labels = Object.fromEntries((v?.payees ?? []).map((p) => [p.payee, p.label]));
  const mine = (payments.data?.payments ?? []).filter((p) => p.agent === agent);
  const myNotes = (notes.data ?? []).filter((n) => n.agent === agent);
  const extras = v ? policyExtras(v) : [];
  const refresh = () => refreshOwner();

  return (
    <>
      <PageHeader
        crumb={
          <>
            <Link to={href("/app/agents")}>Agents</Link> / {v ? agentTitle(v) : "Agent"}
          </>
        }
        title={view.isLoading ? <Skeleton width={240} height={30} /> : title}
        description={
          <span className="row" style={{ gap: 10 }}>
            {v && <Pill tone={STATUS_TONE[v.status]}>{STATUS_TEXT[v.status]}</Pill>}
            <Hash value={evmToQor(agent)} href={explorerAddress(agent)} short label="Identity" />
          </span>
        }
        actions={
          v?.activeKey && !readOnly ? (
            <RevokeButton
              owner={owner.address}
              keyHex={v.activeKey.pubkeyHex}
              name={title}
              onDone={(tx) => {
                setRevoked(tx);
                refresh();
              }}
            />
          ) : undefined
        }
      />
      <div className="stack-lg">
        {readOnly && <ReadOnlyBanner owner={owner} connected={connected} />}
        {revoked && (
          <Note tone="ok" role="status">
            <strong>Session key revoked.</strong>
            <span>
              QoreChain no longer accepts it.{" "}
              <a href={explorerTx(revoked)} target="_blank" rel="noreferrer">
                View transaction
              </a>
            </span>
          </Note>
        )}
        {view.isError && <LoadError title="Could not read this agent from QoreChain" error={view.error} onRetry={() => void view.refetch()} />}
        {view.data === null && (
          <Note tone="warn">
            No session key or policy for this agent was found on this account. You can still sign a policy; the agent also needs a linked session key (
            <Link to="/app/link">link it</Link>).
          </Note>
        )}
        <NotDeployed what="Payee policies live in it, so they cannot be read or saved yet." />

        <div className="detail-grid">
          <div className="stack-lg">
            <SectionCard title="Limits" sub="Enforced by QoreChain on every use of the session key">
              <div className="limits" style={{ borderTop: 0 }}>
                <div>
                  <span className="limit-label">Per payment</span>
                  <span className="limit-value">{rule ? formatQor(rule.perTxLimit) : "None"}</span>
                </div>
                <div>
                  <span className="limit-label">Per day (chain)</span>
                  <span className="limit-value">{rule ? formatQor(rule.dailyLimit) : "None"}</span>
                </div>
                <div>
                  <span className="limit-label">{key?.revoked ? "Session key" : "Key expires in"}</span>
                  <span className="limit-value num" title={key ? formatDateTime(fromUnix(key.expiryUnix)) : undefined}>
                    {!key ? "No key" : key.revoked ? "Revoked" : formatCountdown(secondsLeft)}
                  </span>
                </div>
                <div>
                  <span className="limit-label">Paid today</span>
                  <span className="limit-value">{spent !== undefined ? formatQor(spent) : "…"}</span>
                </div>
              </div>
              <div className="card-body stack">
                {rule && spent !== undefined && rule.dailyLimit > 0n && (
                  <Meter soft label="Today against the chain’s daily limit" value={spent} max={rule.dailyLimit} valueText={`${formatQor(spent)} of ${formatQor(rule.dailyLimit)}`} />
                )}
                {v?.policy?.agentDailyCap !== undefined && v.policy.agentDailyCap > 0n && (
                  <Meter
                    label="Today against this agent’s own daily limit"
                    value={v.policy.agentSpentToday ?? 0n}
                    max={v.policy.agentDailyCap}
                    valueText={`${formatWei(v.policy.agentSpentToday ?? 0n)} of ${formatWei(v.policy.agentDailyCap)}`}
                  />
                )}
                {v?.policy?.budget !== undefined && v.policy.budget > 0n && (
                  <Meter
                    label="Policy budget used"
                    value={v.policy.budgetUsed ?? 0n}
                    max={v.policy.budget}
                    valueText={`${formatWei(v.policy.budgetUsed ?? 0n)} of ${formatWei(v.policy.budget)}, ${formatWei(v.policy.budget - (v.policy.budgetUsed ?? 0n))} left`}
                  />
                )}
                {extras.length > 0 && (
                  <dl className="kv">
                    {extras.map(([k, val]) => (
                      <div key={k} style={{ display: "contents" }}>
                        <dt>{k}</dt>
                        <dd>{val}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {key && (
                  <dl className="kv">
                    <dt>Session key (ed25519)</dt>
                    <dd>
                      <Hash value={key.pubkeyHex} short />
                    </dd>
                    <dt>Permissions</dt>
                    <dd>{key.permissions.join(", ") || "none"}</dd>
                    <dt>{key.revoked ? "Was valid until" : "Expires"}</dt>
                    <dd>{formatDateTime(fromUnix(key.expiryUnix))}</dd>
                  </dl>
                )}
                {v?.warnings.map((w) => (
                  <Note key={w} tone="warn">
                    {w}
                  </Note>
                ))}
              </div>
            </SectionCard>

            <section className="card" id="policy" aria-labelledby="policy-title">
              <div className="card-head">
                <div className="stack-sm" style={{ gap: 2 }}>
                  <h2 className="card-title" id="policy-title">
                    Payee policy
                  </h2>
                  <span className="card-sub">Who this agent may pay and how much each may receive per UTC day</span>
                </div>
                {v?.policy && (
                  <span className="xs muted">
                    Version {v.policy.version.toString()}, signed <When unix={v.policy.updatedAt} />
                    {v.policy.nativeTx !== `0x${"0".repeat(64)}` && (
                      <>
                        {" "}
                        <a href={explorerTx(v.policy.nativeTx.slice(2).toUpperCase())} target="_blank" rel="noreferrer">
                          (your signature)
                        </a>
                      </>
                    )}
                  </span>
                )}
              </div>
              {view.isLoading ? (
                <div className="card-body">
                  <Skeleton height={120} />
                </div>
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
                              <div className="cell-title">{p.label}</div>
                              <a className="hash" href={explorerAddress(p.payee)} target="_blank" rel="noreferrer">
                                {p.payee}
                              </a>
                            </td>
                            <td className="right amount">{formatWei(p.spentToday)}</td>
                            <td className="right amount">{formatWei(p.dailyCap)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="card-body">
                    <p className="small muted">{GUARD.address ? "No payees: this agent cannot pay anyone." : "Shown once the contract is deployed."}</p>
                  </div>
                )
              ) : (
                <div className="card-body">
                  <PolicyEditor
                    key={v?.policy?.version.toString() ?? "none"}
                    owner={owner.address}
                    ownerEvm={owner.evm}
                    agent={agent}
                    current={v?.payees ?? []}
                    currentPolicy={v?.policy}
                    onSaved={refresh}
                  />
                </div>
              )}
            </section>

            <SectionCard title="Payments by this agent" action={<Link className="small strong" to={href("/app/payments")}>All payments</Link>}>
              {payments.isError ? (
                <LoadError title="Could not read payments" error={payments.error} onRetry={() => void payments.refetch()} />
              ) : !payments.data ? (
                <SkeletonList rows={2} />
              ) : mine.length === 0 ? (
                <Empty icon={ICONS.receipt} title="No payments yet">
                  <p>This agent’s payments and their receipts appear here.</p>
                </Empty>
              ) : (
                <ul className="rows">
                  {mine.slice(0, 8).map((p) => (
                    <li key={p.intentId}>
                      <Link className="row-item" to={href(`/app/payments/${p.intentId}`)}>
                        <span className="row-icon ok">
                          <Icon d={ICONS.coins} size={18} />
                        </span>
                        <span className="row-main">
                          <span className="row-title">{labels[p.payee] ?? `${p.payee.slice(0, 8)}…${p.payee.slice(-6)}`}</span>
                          <span className="row-meta">
                            <span>“{p.purpose}”</span>
                            <When unix={p.at} />
                          </span>
                        </span>
                        <span className="row-side">{formatWei(p.amount)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>
          </div>

          <aside className="stack-lg" id="messages">
            <SectionCard title="Message your agents" sub="Signed in QoreX, verified by the chain">
              <div className="card-body">
                <Composer owner={owner.address} readOnly={readOnly} />
              </div>
            </SectionCard>
            <SectionCard title="Notes from this agent" sub="Signed with its ML-DSA-87 key, verified by the contract">
              {notes.isError ? (
                <LoadError title="Could not read notes" error={notes.error} onRetry={() => void notes.refetch()} />
              ) : !notes.data ? (
                <SkeletonList rows={2} />
              ) : myNotes.length === 0 ? (
                <Empty icon={ICONS.note} title="No notes yet">
                  <p>Your agent reports back here with send_note.</p>
                </Empty>
              ) : (
                <ul className="rows">
                  {myNotes.slice(0, 6).map((n) => (
                    <li key={n.noteId} className="row-item">
                      <span className="row-main">
                        <span className="row-title" style={{ fontWeight: 500 }}>
                          {n.text}
                        </span>
                        <span className="row-meta">
                          <When unix={n.at} />
                          <Link to={`/app/verify?q=${n.noteId}`}>Verify</Link>
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>
          </aside>
        </div>
      </div>
    </>
  );
}
