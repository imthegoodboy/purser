import { Link } from "react-router-dom";
import type { AgentView, ChainRule } from "../lib/agents";
import { STATUS_TEXT, STATUS_TONE } from "../lib/agents";
import { explorerAddress } from "../lib/config";
import { formatCountdown, formatDateTime, formatQor, formatWei, fromUnix, weiToUqor } from "../lib/format";
import type { Payment } from "../lib/guard";
import { agentTitle } from "./AppBits";
import { Icon, ICONS, Meter, Note, Pill } from "./Bits";
import { useNow } from "./Motion";
import { useAppHref } from "./Owner";
import { RevokeButton } from "./Revoke";

export { agentTitle };

/** What this agent paid today (UTC) through the contract: from policyOf on v2, else from today's payments. */
export function spentToday(view: AgentView, today?: Payment[]): bigint | undefined {
  if (view.policy?.agentSpentToday !== undefined) return weiToUqor(view.policy.agentSpentToday);
  if (!today || !view.agent) return undefined;
  return today.filter((p) => p.agent === view.agent).reduce((s, p) => s + weiToUqor(p.amount), 0n);
}

/** The extra v2 policy limits, as label/value pairs (empty on v1). */
export function policyExtras(view: AgentView): Array<[string, string]> {
  const p = view.policy;
  if (!p) return [];
  const out: Array<[string, string]> = [];
  if (p.agentDailyCap !== undefined) out.push(["Agent limit per day", p.agentDailyCap > 0n ? formatWei(p.agentDailyCap) : "No extra limit"]);
  if (p.maxPaymentsPerDay !== undefined)
    out.push(["Payments today", p.maxPaymentsPerDay > 0n ? `${(p.agentPaymentsToday ?? 0n).toString()} of ${p.maxPaymentsPerDay.toString()}` : `${(p.agentPaymentsToday ?? 0n).toString()}, no limit`]);
  if (p.budget !== undefined) out.push(["Budget", p.budget > 0n ? `${formatWei(p.budgetUsed ?? 0n)} used of ${formatWei(p.budget)}` : "No budget"]);
  if (p.approvalAbove !== undefined) out.push(["Needs your approval", p.approvalAbove > 0n ? `Above ${formatWei(p.approvalAbove)}` : "Never"]);
  return out;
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
  today?: Payment[];
  readOnly: boolean;
  onChanged: (revokedTx?: string) => void;
}) {
  const href = useAppHref();
  const now = useNow(1000);
  const key = view.activeKey ?? view.keys[0];
  const secondsLeft = key ? key.expiryUnix - Math.floor(now / 1000) : 0;
  const spent = spentToday(view, today);
  const policyLeft = view.policy ? Number(view.policy.validUntil) - Math.floor(now / 1000) : undefined;
  const detail = view.agent ? href(`/app/agent/${view.agent}`) : undefined;
  const extras = policyExtras(view);

  return (
    <article className="card agent-card" aria-label={agentTitle(view)}>
      <div className="agent-card-head">
        <div className="row top" style={{ gap: 14, flexWrap: "nowrap", minWidth: 0 }}>
          <span className="agent-avatar" aria-hidden>
            <Icon d={ICONS.bot} />
          </span>
          <div className="stack-sm" style={{ gap: 2 }}>
            {detail ? (
              <Link className="agent-name" to={detail}>
                {agentTitle(view)}
              </Link>
            ) : (
              <span className="agent-name">{agentTitle(view)}</span>
            )}
            {view.agent ? (
              <span className="xs muted">
                Identity{" "}
                <a className="hash" href={explorerAddress(view.agent)} target="_blank" rel="noreferrer" title={view.agent}>
                  {view.agent.slice(0, 10)}…{view.agent.slice(-8)}
                </a>
              </span>
            ) : (
              <span className="xs muted">Linked outside this dashboard; its label names no agent identity.</span>
            )}
          </div>
        </div>
        <Pill tone={STATUS_TONE[view.status]}>{STATUS_TEXT[view.status]}</Pill>
      </div>

      <div className="limits">
        <div>
          <span className="limit-label">Per payment</span>
          <span className="limit-value">{rule ? formatQor(rule.perTxLimit) : "None set"}</span>
        </div>
        <div>
          <span className="limit-label">Per day (chain)</span>
          <span className="limit-value">{rule ? formatQor(rule.dailyLimit) : "None set"}</span>
        </div>
        <div>
          <span className="limit-label">{key?.revoked ? "Session key" : "Key expires in"}</span>
          <span className="limit-value num" title={key ? formatDateTime(fromUnix(key.expiryUnix)) : undefined}>
            {!key ? "No key" : key.revoked ? "Revoked" : formatCountdown(secondsLeft)}
          </span>
        </div>
        <div>
          <span className="limit-label">Paid today</span>
          <span className="limit-value">{spent !== undefined ? formatQor(spent) : view.agent ? "…" : "Not tracked"}</span>
        </div>
      </div>

      <div className="agent-card-body">
        {view.agent && rule && rule.dailyLimit > 0n && spent !== undefined && view.status === "active" && (
          <Meter
            soft
            label="Today against the chain’s daily limit"
            value={spent}
            max={rule.dailyLimit}
            valueText={`${formatQor(spent)} of ${formatQor(rule.dailyLimit)}`}
            foot="The chain’s daily limit is shared by every agent key on your account."
          />
        )}
        {extras.length > 0 && (
          <dl className="kv" style={{ gridTemplateColumns: "minmax(140px, 200px) minmax(0, 1fr)" }}>
            {extras.map(([k, v]) => (
              <div key={k} style={{ display: "contents" }}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        )}
        {view.agent && (
          <div className="stack-sm">
            <div className="row between">
              <span className="strong small">Allowed payees</span>
              {view.policy && policyLeft !== undefined && (
                <span className="xs muted">
                  Policy v{view.policy.version.toString()},{" "}
                  {policyLeft > 0 ? `valid for ${formatCountdown(policyLeft)}` : `ended ${formatDateTime(fromUnix(view.policy.validUntil))}`}
                </span>
              )}
            </div>
            {view.payees.length === 0 ? (
              <p className="small muted">
                {view.policy ? "The policy lists no payees: the agent cannot pay anyone." : "No payee policy yet: the agent cannot pay anyone until you sign one."}
              </p>
            ) : (
              <div className="row" style={{ gap: 8 }}>
                {view.payees.map((p) => (
                  <span key={p.payee} className="tag" title={p.payee} style={{ height: "auto", padding: "4px 10px" }}>
                    {p.label}
                    <span className="muted" style={{ fontWeight: 500, marginLeft: 6 }}>
                      {formatWei(p.spentToday)} / {formatWei(p.dailyCap)} today
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
        {view.warnings.map((w) => (
          <Note key={w} tone="warn">
            {w}
          </Note>
        ))}
      </div>

      <div className="agent-card-foot">
        {detail && (
          <>
            <Link className="btn sm" to={detail}>
              {view.policy || readOnly ? "Open agent" : "Set payees"}
            </Link>
            <Link className="btn secondary sm" to={href("/app/messages")}>
              <Icon d={ICONS.message} size={15} />
              Message
            </Link>
          </>
        )}
        <span className="spacer" />
        {view.activeKey && !readOnly && <RevokeButton owner={owner} keyHex={view.activeKey.pubkeyHex} name={agentTitle(view)} onDone={onChanged} />}
      </div>
    </article>
  );
}
