import { useState } from "react";
import { Link } from "react-router-dom";
import { agentTitle, OwnerPage, SectionCard, type OwnerCtx } from "../../components/AppBits";
import { AgentCard } from "../../components/AgentCard";
import { Empty, Icon, ICONS, LoadError, Note, Pill, Skeleton } from "../../components/Bits";
import { useAppHref } from "../../components/Owner";
import { STATUS_TEXT, STATUS_TONE, type SessionKey } from "../../lib/agents";
import { explorerTx } from "../../lib/config";
import { formatDateTime, fromUnix } from "../../lib/format";
import { useAgentViews, useRefreshOwner, useToday } from "../../lib/queries";

export function Agents() {
  return (
    <OwnerPage
      title="Agents"
      description="Each agent has a session key on your account (limits enforced by QoreChain) and a payee policy you signed (enforced by the contract)."
      gateReason="Connect QoreX to see and manage the agents linked to your account."
      actions={({ readOnly }) =>
        !readOnly && (
          <Link className="btn" to="/app/link">
            <Icon d={ICONS.plus} size={16} />
            Link an agent
          </Link>
        )
      }
    >
      {(ctx) => <AgentList {...ctx} />}
    </OwnerPage>
  );
}

function AgentList({ owner, readOnly }: OwnerCtx) {
  const href = useAppHref();
  const { chain, agents } = useAgentViews(owner);
  const today = useToday(owner);
  const refresh = useRefreshOwner(owner);
  const [revoked, setRevoked] = useState<string>();

  const all = agents.data ?? [];
  // Agents with a live session key get a full card; the rest fold away.
  const views = all.filter((v) => v.activeKey);
  const inactive = all.filter((v) => !v.activeKey && v.agent);
  // Keys that name no agent and no longer work are history.
  const past = all.filter((v) => !v.activeKey && !v.agent);

  return (
    <>
      {revoked && (
        <Note tone="ok" role="status">
          <strong>Session key revoked.</strong>
          <span>
            QoreChain no longer accepts it: that agent cannot pay or post notes until you link a new key.{" "}
            <a href={explorerTx(revoked)} target="_blank" rel="noreferrer">
              View transaction
            </a>
          </span>
        </Note>
      )}
      {chain.isError || agents.isError ? (
        <div className="card">
          <LoadError title="Could not read your agents from QoreChain" error={chain.error ?? agents.error} onRetry={() => void chain.refetch()} />
        </div>
      ) : !agents.data ? (
        <div className="card card-pad stack" aria-busy="true" aria-label="Loading agents">
          <Skeleton width="35%" height={22} />
          <Skeleton height={56} />
          <Skeleton width="70%" height={14} />
        </div>
      ) : views.length === 0 && inactive.length === 0 && past.length === 0 ? (
        <div className="card">
          <Empty icon={ICONS.bot} title="No agents linked to this account yet">
            <p>Install the Purser MCP server, print a link code and paste it here. Your agent gets a session key with limits you choose.</p>
            <span className="row">
              {!readOnly && (
                <Link className="btn sm" to="/app/link">
                  Link an agent
                </Link>
              )}
              <Link className="btn secondary sm" to="/mcp">
                Install guide
              </Link>
            </span>
          </Empty>
        </div>
      ) : (
        <div className="agent-list">
          {views.length === 0 && (
            <div className="card">
              <Empty icon={ICONS.bot} title="No agent can act right now">
                <p>Every session key on this account is revoked or expired. Link a new key to use an agent again; its payee policy is kept.</p>
                {!readOnly && (
                  <span className="row">
                    <Link className="btn sm" to="/app/link">
                      Link an agent
                    </Link>
                  </span>
                )}
              </Empty>
            </div>
          )}
          {views.map((v) => (
            <AgentCard
              key={v.agent ?? v.keys[0]?.pubkeyHex}
              view={v}
              owner={owner.address}
              rule={chain.data?.activeRule}
              today={today.data}
              readOnly={readOnly}
              onChanged={(tx) => {
                if (tx) setRevoked(tx);
                refresh();
              }}
            />
          ))}
          {inactive.length > 0 && (
            <SectionCard title="Inactive agents" sub="Their keys are revoked or expired; their policies and history stay on chain">
              <ul className="rows">
                {inactive.map((v) => {
                  const last = v.keys[0];
                  return (
                    <li key={v.agent}>
                      <Link className="row-item" to={href(`/app/agent/${v.agent}`)}>
                        <span className="row-icon">
                          <Icon d={ICONS.bot} size={18} />
                        </span>
                        <span className="row-main">
                          <span className="row-title">{agentTitle(v)}</span>
                          <span className="row-meta">
                            <Pill tone={STATUS_TONE[v.status]}>{STATUS_TEXT[v.status]}</Pill>
                            <span>{v.policy ? `Policy v${v.policy.version.toString()}, ${v.payees.length} payee${v.payees.length === 1 ? "" : "s"}` : "No policy"}</span>
                            {last && <span>{last.revoked ? "Key revoked" : `Key expired ${formatDateTime(fromUnix(last.expiryUnix))}`}</span>}
                            <span>
                              {v.keys.length} key{v.keys.length === 1 ? "" : "s"}
                            </span>
                          </span>
                        </span>
                        <span className="row-side">
                          <Icon d={ICONS.chevronRight} size={18} />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </SectionCard>
          )}
          {past.length > 0 && <PastKeys keys={past.flatMap((v) => v.keys)} />}
        </div>
      )}
    </>
  );
}

function PastKeys({ keys }: { keys: SessionKey[] }) {
  return (
    <SectionCard title="Expired and revoked session keys" sub="Keys that name no agent and can no longer act">
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Label</th>
              <th>Key</th>
              <th>State</th>
              <th>Until</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.pubkeyHex}>
                <td>{k.name || k.label || "Unnamed"}</td>
                <td className="hash">{k.pubkeyHex.slice(0, 12)}…</td>
                <td>{k.revoked ? "Revoked" : "Expired"}</td>
                <td className="small nowrap">{formatDateTime(fromUnix(k.expiryUnix))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SectionCard>
  );
}
