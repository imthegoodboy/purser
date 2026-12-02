import { Link } from "react-router-dom";
import type { AgentView, ChainRule } from "../lib/agents";
import { STATUS_TEXT, STATUS_TONE } from "../lib/agents";
import { explorerAddress } from "../lib/config";
import { formatCountdown, formatDateTime, formatQor, formatWei, fromUnix, weiToUqor } from "../lib/format";
import type { Payment } from "../lib/guard";
import { Hash, Icon, ICONS, Meter, Note, Pill } from "./Bits";
import { useNow } from "./Motion";
import { RevokeButton } from "./Revoke";

export function agentTitle(v: Pick<AgentView, "name" | "agent">): string {
  if (v.name) return v.name;
  return v.agent ? `Agent ${v.agent.slice(0, 6)}…${v.agent.slice(-4)}` : "Unnamed session key";
}

export function AgentCard({
  view,
  owner,
  rule,
  today,
  readOnly,
  onChanged,
}: {
  view: AgentView;
  owner: string;
  rule?: ChainRule;
  /** Today's (UTC) payments of the owner, from the contract; undefined while loading or not deployed. */
  today?: Payment[];
  readOnly: boolean;
  onChanged: (revokedTx?: string) => void;
}) {
  const now = useNow(1000);
  const key = view.activeKey ?? view.keys[0];
  const secondsLeft = key ? key.expiryUnix - Math.floor(now / 1000) : 0;
  const spentTodayUqor = today && view.agent ? today.filter((p) => p.agent === view.agent).reduce((s, p) => s + weiToUqor(p.amount), 0n) : undefined;
  const policyLeft = view.policy ? Number(view.policy.validUntil) - Math.floor(now / 1000) : undefined;

  return (
    <article className="card agent-card" aria-label={agentTitle(view)}>
      <div className="agent-head">
        <div className="agent-id">
          <span className="agent-name">{agentTitle(view)}</span>
          {view.agent ? (
            <span className="xs faint">
              Identity{" "}
              <a className="hash" href={explorerAddress(view.agent)} target="_blank" rel="noreferrer" title={view.agent}>
                {view.agent.slice(0, 10)}…{view.agent.slice(-8)}
              </a>
            </span>
          ) : (
            <span className="xs faint">Linked outside this dashboard; its label names no agent identity.</span>
          )}
        </div>
        <Pill tone={STATUS_TONE[view.status]}>{STATUS_TEXT[view.status]}</Pill>
      </div>

      <div className="agent-limits">
        <div className="limit">
          <span className="limit-label">Per payment (chain)</span>
          <span className="limit-value">{rule ? formatQor(rule.perTxLimit) : "None set"}</span>
        </div>
        <div className="limit">
          <span className="limit-label">Daily limit (chain)</span>
          <span className="limit-value">{rule ? formatQor(rule.dailyLimit) : "None set"}</span>
        </div>
        <div className="limit">
          <span className="limit-label">{key?.revoked ? "Key revoked" : "Key expires in"}</span>
          <span className="limit-value" title={key ? formatDateTime(fromUnix(key.expiryUnix)) : undefined}>
            {!key ? "No key" : key.revoked ? "Revoked" : formatCountdown(secondsLeft)}
          </span>
        </div>
      </div>

      {view.agent && rule && rule.dailyLimit > 0n && spentTodayUqor !== undefined && (
        <Meter
          label="Paid today by this agent (UTC)"
          value={spentTodayUqor}
          max={rule.dailyLimit}
          valueText={`${formatQor(spentTodayUqor)} of ${formatQor(rule.dailyLimit)}`}
          foot="Counted from the QoreGuard payments recorded today. The chain’s daily limit is shared by every agent key on your account."
        />
      )}

      {view.agent && (
        <div className="stack-sm">
          <div className="row between">
            <span className="subheading" style={{ fontSize: "0.9375rem" }}>
              Payees
            </span>
            {view.policy && policyLeft !== undefined && (
              <span className="xs faint">
                Policy v{view.policy.version.toString()},{" "}
                {policyLeft > 0 ? `valid for ${formatCountdown(policyLeft)}` : `ended ${formatDateTime(fromUnix(view.policy.validUntil))}`}
              </span>
            )}
          </div>
          {view.payees.length === 0 ? (
            <p className="small muted">
              {view.policy ? "The policy lists no payees: the agent cannot pay anyone." : "No payee policy yet: the agent cannot pay anyone until you set one."}
            </p>
          ) : (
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
                  {view.payees.map((p) => (
                    <tr key={p.payee}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{p.label}</div>
                        <a className="hash" href={explorerAddress(p.payee)} target="_blank" rel="noreferrer" title={p.payee}>
                          {p.payee.slice(0, 10)}…{p.payee.slice(-6)}
                        </a>
                      </td>
                      <td className="right num">{formatWei(p.spentToday)}</td>
                      <td className="right num">{formatWei(p.dailyCap)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {key && (
        <div className="xs faint">
          Session key <Hash value={key.pubkeyHex} short /> · permissions {key.permissions.join(", ") || "none"}
        </div>
      )}

      {view.warnings.map((w) => (
        <Note key={w} tone="warn">
          {w}
        </Note>
      ))}

      <div className="agent-actions">
        {view.agent && (
          <>
            <Link className="btn small" to={`/app/agent/${view.agent}`}>
              <Icon d={ICONS.file} size={16} />
              {view.policy ? "Edit policy" : "Set policy"}
            </Link>
            <Link className="btn secondary small" to={`/app/agent/${view.agent}#messages`}>
              <Icon d={ICONS.message} size={16} />
              Message agent
            </Link>
          </>
        )}
        {view.activeKey && !readOnly && (
          <RevokeButton owner={owner} keyHex={view.activeKey.pubkeyHex} name={agentTitle(view)} onDone={onChanged} />
        )}
      </div>
    </article>
  );
}
