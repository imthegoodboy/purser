import { Link } from "react-router-dom";
import { agentTitle, namesFrom, OwnerPage, SectionCard, TextLink, When, type OwnerCtx } from "../../components/AppBits";
import { spentToday } from "../../components/AgentCard";
import { Empty, Icon, ICONS, LoadError, Meter, Note, Pill, Skeleton, SkeletonList } from "../../components/Bits";
import { useAppHref, useOwnerBasics } from "../../components/Owner";
import { shortAddress } from "../../lib/address";
import { STATUS_TEXT, STATUS_TONE } from "../../lib/agents";
import { BRAND } from "../../lib/contract";
import { explorerAddress, GUARD, LIMITS } from "../../lib/config";
import { formatQor, formatWei, weiToUqor } from "../../lib/format";
import { useAgentViews, useAlerts, useAllPayments, useApprovals, useMessages, useToday } from "../../lib/queries";

export function Overview() {
  const href = useAppHref();
  return (
    <OwnerPage
      title="Overview"
      description="Your agents, what they spent today and anything that needs you. Read live from QoreChain."
      gateReason="Connect QoreX to see the agents linked to your account and manage them."
      actions={({ readOnly }) =>
        !readOnly ? (
          <Link className="btn" to="/app/link">
            <Icon d={ICONS.plus} size={16} />
            Link an agent
          </Link>
        ) : (
          <Link className="btn secondary" to={href("/app/agents")}>
            See agents
          </Link>
        )
      }
    >
      {(ctx) => <Dashboard {...ctx} />}
    </OwnerPage>
  );
}

function Dashboard({ owner, readOnly }: OwnerCtx) {
  const href = useAppHref();
  const { balance, pqc } = useOwnerBasics(owner);
  const { chain, agents } = useAgentViews(owner);
  const today = useToday(owner);
  const alerts = useAlerts(owner);
  const approvals = useApprovals(owner);
  const payments = useAllPayments(owner);
  const messages = useMessages(owner);

  const rule = chain.data?.activeRule;
  const views = agents.data ?? [];
  // Agents that can act now; the rest (revoked or expired keys only) are listed on the Agents page.
  const live = views.filter((v) => v.activeKey);
  const inactive = views.filter((v) => !v.activeKey && v.agent);
  const active = views.filter((v) => v.status === "active");
  const names = namesFrom(views);
  const todayUqor = today.data?.reduce((s, p) => s + weiToUqor(p.amount), 0n);
  const hasKey = (chain.data?.keys.length ?? 0) > 0;
  const hasPolicy = views.some((v) => v.policy && v.payees.length > 0);
  const onboardingDone = hasKey && hasPolicy;

  return (
    <>
      {alerts.active.length > 0 && (
        <Note tone="bad" role="alert">
          <strong>
            {alerts.active.length === 1 ? "A session key spent outside Purser" : `${alerts.active.length} session-key spends went outside Purser`} and can still act.
          </strong>
          <span>
            These transfers did not go through your payee list. <Link to={href("/app/alerts")}>Review the alerts</Link> and revoke the key if you did
            not expect them.
          </span>
        </Note>
      )}
      {approvals.pending.length > 0 && (
        <Note tone="warn" role="status">
          <strong>
            {approvals.pending.length === 1 ? "An agent is waiting for your approval" : `${approvals.pending.length} payments are waiting for your approval`}
          </strong>
          <span>
            <Link to={href("/app/approvals")}>Open approvals</Link> to approve or decline in QoreX.
          </span>
        </Note>
      )}

      <div className="tiles">
        <div className="card tile">
          <span className="tile-label">Balance</span>
          <span className="tile-value">
            {balance.data !== undefined ? formatQor(balance.data, { maxDecimals: 3 }) : balance.isError ? "Unavailable" : <Skeleton width="70%" height={28} />}
          </span>
          <span className="tile-foot">
            <a href={explorerAddress(owner.address)} target="_blank" rel="noreferrer" className="hash">
              {shortAddress(owner.address, 10, 6)}
            </a>
          </span>
        </div>
        <div className="card tile">
          <span className="tile-label">Post-quantum key</span>
          <span className="tile-value">
            {pqc.data ? (pqc.data.registered ? "ML-DSA-87" : "Not registered") : pqc.isError ? "Unavailable" : <Skeleton width="60%" height={28} />}
          </span>
          <span className="tile-foot">
            {pqc.data?.registered
              ? `Registered on chain, ${((pqc.data.publicKey.length - 2) / 2).toLocaleString()}-byte public key`
              : pqc.data
                ? "Finish QoreX’s post-quantum setup to sign"
                : " "}
          </span>
        </div>
        <div className="card tile">
          <span className="tile-label">Agents</span>
          <span className="tile-value">{agents.data ? `${active.length} active` : chain.isError ? "Unavailable" : <Skeleton width="50%" height={28} />}</span>
          <span className="tile-foot">{agents.data ? `${live.length} with a live key, ${inactive.length} inactive` : " "}</span>
        </div>
        <div className={`card tile ${alerts.active.length ? "alert" : ""}`}>
          <span className="tile-label">Paid today (UTC)</span>
          <span className="tile-value">
            {todayUqor !== undefined ? formatQor(todayUqor) : !GUARD.address ? "No contract" : today.isError ? "Unavailable" : <Skeleton width="60%" height={28} />}
          </span>
          <span className="tile-foot">
            {rule ? `Chain limit ${formatQor(rule.dailyLimit)} a day, ${formatQor(rule.perTxLimit)} a payment` : chain.data ? "No spending rule on this account" : " "}
          </span>
        </div>
      </div>

      {rule && todayUqor !== undefined && rule.dailyLimit > 0n && (
        <div className="card card-pad">
          <Meter
            soft
            label="Paid through Purser today, against the chain’s daily limit for agent keys"
            value={todayUqor}
            max={rule.dailyLimit}
            valueText={`${formatQor(todayUqor)} of ${formatQor(rule.dailyLimit)}`}
            foot={
              todayUqor > rule.dailyLimit
                ? "More than the current limit: the daily limit was changed today, and QoreChain counts from the moment the rule was set. Purser counts every payment since 00:00 UTC."
                : alerts.unguarded.length > 0
                  ? "Plain transfers by session keys also count toward the chain’s limit; see Alerts."
                  : "Counted from the payments the contract recorded since 00:00 UTC."
            }
          />
        </div>
      )}

      {pqc.data && !pqc.data.registered && !readOnly && (
        <Note tone="warn">
          <strong>This account has no ML-DSA-87 key registered on QoreChain.</strong>
          <span>QoreX registers it with a small transaction during its post-quantum setup. You need it to sign payee policies and messages.</span>
        </Note>
      )}
      {chain.data && rule && !chain.data.guardRuleFirst && (
        <Note tone="warn">
          The first enabled spending rule on this account is “{rule.id}”, not Purser’s. The chain applies it to every agent key. Linking an agent puts
          Purser’s rule (“{LIMITS.ruleId}”) first.
        </Note>
      )}

      {chain.data && !onboardingDone && (
        <SectionCard title="Get your first agent paying" sub={`${(hasKey ? 2 : 0) + (hasPolicy ? 1 : 0)} of 3 done`}>
          <ol className="checklist">
            <li className={hasKey ? "done" : ""}>
              <span className="ring">{hasKey ? "✓" : "1"}</span>
              <div>
                <div className="cl-title">Install the MCP server next to your agent</div>
                <div className="cl-detail">It creates the agent’s keys and prints a link code ({BRAND.cli} link-code).</div>
              </div>
              {!hasKey && <TextLink to="/mcp">Install guide</TextLink>}
            </li>
            <li className={hasKey ? "done" : ""}>
              <span className="ring">{hasKey ? "✓" : "2"}</span>
              <div>
                <div className="cl-title">Link the agent with limits</div>
                <div className="cl-detail">Per payment, per day and an expiry, enforced by QoreChain.</div>
              </div>
              {!hasKey && !readOnly && <TextLink to="/app/link">Link an agent</TextLink>}
            </li>
            <li className={hasPolicy ? "done" : ""}>
              <span className="ring">{hasPolicy ? "✓" : "3"}</span>
              <div>
                <div className="cl-title">Choose who it may pay</div>
                <div className="cl-detail">Sign a payee list with daily caps in QoreX. Until then the contract refuses every payment.</div>
              </div>
              {hasKey && !hasPolicy && views.find((v) => v.agent) && (
                <TextLink to={href(`/app/agent/${views.find((v) => v.agent)!.agent}`)}>Set payees</TextLink>
              )}
            </li>
          </ol>
        </SectionCard>
      )}

      <div className="overview-grid">
        <div className="stack-lg">
          <SectionCard title="Agents" action={<TextLink to={href("/app/agents")}>All agents</TextLink>}>
            {chain.isError || agents.isError ? (
              <LoadError title="Could not read your agents from QoreChain" error={chain.error ?? agents.error} onRetry={() => void chain.refetch()} />
            ) : !agents.data ? (
              <SkeletonList rows={2} />
            ) : live.length === 0 && inactive.length > 0 ? (
              <Empty icon={ICONS.bot} title="No agent can act right now">
                <p>
                  {inactive.length} agent{inactive.length === 1 ? " has" : "s have"} only revoked or expired keys. Link a new key to use one again.
                </p>
                <span className="row">
                  <Link className="btn secondary sm" to={href("/app/agents")}>
                    See agents
                  </Link>
                </span>
              </Empty>
            ) : live.length === 0 ? (
              <Empty icon={ICONS.bot} title="No agents linked yet">
                <p>Install the MCP server, then paste your agent’s link code to give it a session key with limits you choose.</p>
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
            ) : (
              <ul className="rows">
                {live.slice(0, 5).map((v) => {
                  const spent = spentToday(v, today.data);
                  const inner = (
                    <>
                      <span className="row-icon">
                        <Icon d={ICONS.bot} size={18} />
                      </span>
                      <span className="row-main">
                        <span className="row-title">{agentTitle(v)}</span>
                        <span className="row-meta">
                          <Pill tone={STATUS_TONE[v.status]}>{STATUS_TEXT[v.status]}</Pill>
                          <span>{v.payees.length ? `${v.payees.length} payee${v.payees.length === 1 ? "" : "s"}` : "No payees"}</span>
                        </span>
                      </span>
                      <span className="row-side">{spent !== undefined ? formatQor(spent) : ""}</span>
                    </>
                  );
                  return (
                    <li key={v.agent ?? v.keys[0]?.pubkeyHex}>
                      {v.agent ? (
                        <Link className="row-item" to={href(`/app/agent/${v.agent}`)}>
                          {inner}
                        </Link>
                      ) : (
                        <div className="row-item">{inner}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </SectionCard>

          <SectionCard title="Recent payments" action={<TextLink to={href("/app/payments")}>All payments</TextLink>}>
            {!GUARD.address ? (
              <Empty icon={ICONS.receipt} title="Payments appear once the contract is deployed" />
            ) : payments.isError ? (
              <LoadError title="Could not read payments" error={payments.error} onRetry={() => void payments.refetch()} />
            ) : !payments.data ? (
              <SkeletonList rows={3} />
            ) : payments.data.payments.length === 0 ? (
              <Empty icon={ICONS.receipt} title="No payments yet">
                <p>When your agent pays an allowed payee, the payment and its receipt appear here.</p>
              </Empty>
            ) : (
              <ul className="rows">
                {payments.data.payments.slice(0, 5).map((p) => (
                  <li key={p.intentId}>
                    <Link className="row-item" to={href(`/app/payments/${p.intentId}`)}>
                      <span className="row-icon ok">
                        <Icon d={ICONS.coins} size={18} />
                      </span>
                      <span className="row-main">
                        <span className="row-title">{names.payee(p.payee)}</span>
                        <span className="row-meta">
                          <span>“{p.purpose}”</span>
                          <span>by {names.agent(p.agent)}</span>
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

        <div className="stack-lg">
          <SectionCard title="Your latest messages" action={<TextLink to={href("/app/messages")}>Messages</TextLink>}>
            {messages.isError ? (
              <LoadError title="Could not read messages" error={messages.error} onRetry={() => void messages.refetch()} />
            ) : !messages.data ? (
              <SkeletonList rows={2} />
            ) : messages.data.length === 0 ? (
              <Empty icon={ICONS.message} title="No messages yet">
                <p>Instructions you sign in QoreX for your agents show up here.</p>
              </Empty>
            ) : (
              <ul className="rows">
                {messages.data.slice(0, 3).map((m) => (
                  <li key={m.txHash} className="row-item">
                    <span className="row-icon">
                      <Icon d={ICONS.send} size={16} />
                    </span>
                    <span className="row-main">
                      <span className="row-title" style={{ fontWeight: 500 }}>
                        {m.text}
                      </span>
                      <span className="row-meta">
                        <When date={m.time} />
                        {m.pqcVerified && <span className="ok-text">ML-DSA-87 verified by chain</span>}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>

          <SectionCard title="Security" action={<TextLink to={href("/app/alerts")}>Alerts</TextLink>}>
            <ul className="rows">
              <li className="row-item">
                <span className={`row-icon ${alerts.active.length ? "bad" : "ok"}`}>
                  <Icon d={alerts.active.length ? ICONS.alert : ICONS.shieldCheck} size={18} />
                </span>
                <span className="row-main">
                  <span className="row-title">
                    {alerts.execs.isLoading
                      ? "Checking session-key activity…"
                      : alerts.active.length
                        ? `${alerts.active.length} spend${alerts.active.length === 1 ? "" : "s"} outside Purser`
                        : "No open alerts"}
                  </span>
                  <span className="row-meta">
                    {alerts.execs.data
                      ? `${alerts.guarded.length} executions through Purser, ${alerts.unguarded.length} outside it, in your last 50 transactions`
                      : "Session-key spends that skip the contract are flagged here."}
                  </span>
                </span>
              </li>
              <li className="row-item">
                <span className="row-icon">
                  <Icon d={ICONS.key} size={18} />
                </span>
                <span className="row-main">
                  <span className="row-title">
                    {chain.data ? `${chain.data.keys.filter((k) => !k.revoked && k.expiryUnix > Date.now() / 1000).length} live session keys` : "Session keys"}
                  </span>
                  <span className="row-meta">{rule ? `Rule “${rule.id}”: ${formatQor(rule.perTxLimit)} a payment, ${formatQor(rule.dailyLimit)} a day` : "No spending rule yet"}</span>
                </span>
              </li>
            </ul>
          </SectionCard>
        </div>
      </div>
    </>
  );
}
