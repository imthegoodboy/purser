import { useState } from "react";
import { Link } from "react-router-dom";
import { namesFrom, OwnerPage, SectionCard, When, type OwnerCtx } from "../../components/AppBits";
import { Empty, Icon, ICONS, LoadError, Note, Pill, SkeletonList } from "../../components/Bits";
import { useAppHref } from "../../components/Owner";
import { RevokeButton } from "../../components/Revoke";
import { explorerAddress, explorerTx } from "../../lib/config";
import { formatQor } from "../../lib/format";
import { useAgentViews, useAlerts, useRefreshOwner, type AlertItem } from "../../lib/queries";

export function Alerts() {
  return (
    <OwnerPage
      title="Alerts"
      description="Session-key spends that did not go through the Purser contract. QoreChain still bounds them by your caps, but they skip your payee list."
      gateReason="Connect QoreX to check your account for spends outside Purser."
    >
      {(ctx) => <AlertList {...ctx} />}
    </OwnerPage>
  );
}

function AlertList({ owner, readOnly }: OwnerCtx) {
  const href = useAppHref();
  const alerts = useAlerts(owner);
  const { agents } = useAgentViews(owner);
  const names = namesFrom(agents.data);
  const refresh = useRefreshOwner(owner);
  const [revoked, setRevoked] = useState<string>();
  const resolved = alerts.unguarded.filter((a) => !a.live);
  const keyName = (a: AlertItem) => (a.key?.agent ? names.agents[a.key.agent] : undefined) ?? a.key?.name ?? (a.key?.label || "A session key no longer on your account");

  if (alerts.execs.isError) {
    return (
      <div className="card">
        <LoadError title="Could not read your account’s transactions" error={alerts.execs.error} onRetry={() => void alerts.execs.refetch()} />
      </div>
    );
  }
  if (alerts.execs.isLoading) {
    return (
      <div className="card">
        <SkeletonList rows={3} />
      </div>
    );
  }

  const row = (a: AlertItem, action: boolean) => (
    <li key={`${a.txHash}-${a.pubkey}-${a.to}`} className="row-item">
      <span className={`row-icon ${a.live ? "bad" : "warn"}`}>
        <Icon d={ICONS.alert} size={18} />
      </span>
      <span className="row-main">
        <span className="row-title">
          {formatQor(a.amountUqor)} sent to{" "}
          <a className="hash" href={explorerAddress(a.to)} target="_blank" rel="noreferrer">
            {a.to.slice(0, 10)}…{a.to.slice(-6)}
          </a>
        </span>
        <span className="row-meta">
          <span>
            by <strong>{keyName(a)}</strong> ({a.lane === "cosmos" ? "Cosmos transfer" : a.hasData ? "call to another contract" : "plain EVM transfer"})
          </span>
          <When date={a.time} />
          <a href={explorerTx(a.txHash)} target="_blank" rel="noreferrer">
            Transaction
          </a>
          {a.key && <span className="hash">key {a.pubkey.slice(0, 10)}…</span>}
        </span>
      </span>
      <span className="row-side">
        {action && a.key && !readOnly ? (
          <RevokeButton
            owner={owner.address}
            keyHex={a.key.pubkeyHex}
            name={keyName(a)}
            onDone={(tx) => {
              setRevoked(tx);
              refresh();
            }}
          />
        ) : a.key?.revoked ? (
          <Pill>Key revoked</Pill>
        ) : a.key ? (
          a.live ? <Pill tone="bad">Key still active</Pill> : <Pill>Key expired</Pill>
        ) : (
          <Pill>Key removed</Pill>
        )}
      </span>
    </li>
  );

  return (
    <>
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

      <div className="tiles">
        <div className={`card tile ${alerts.active.length ? "alert" : ""}`}>
          <span className="tile-label">Open alerts</span>
          <span className="tile-value">{alerts.active.length}</span>
          <span className="tile-foot">Spends outside Purser by keys that can still act</span>
        </div>
        <div className="card tile">
          <span className="tile-label">Outside Purser</span>
          <span className="tile-value">{alerts.unguarded.length}</span>
          <span className="tile-foot">{formatQor(alerts.unguarded.reduce((s, a) => s + a.amountUqor, 0n))} in total</span>
        </div>
        <div className="card tile">
          <span className="tile-label">Through Purser</span>
          <span className="tile-value">{alerts.guarded.length}</span>
          <span className="tile-foot">Payments and notes checked by the contract</span>
        </div>
        <div className="card tile">
          <span className="tile-label">Refused by QoreChain</span>
          <span className="tile-value">{alerts.refused.length}</span>
          <span className="tile-foot">Attempts outside Purser the chain stopped</span>
        </div>
      </div>

      <SectionCard title="Open alerts" sub="Revoke the key if you did not expect these transfers">
        {alerts.active.length === 0 ? (
          <Empty icon={ICONS.shieldCheck} title="Nothing needs you">
            <p>Every live session key on this account spent only through the Purser contract in your latest transactions.</p>
          </Empty>
        ) : (
          <ul className="rows">{alerts.active.map((a) => row(a, true))}</ul>
        )}
      </SectionCard>

      {resolved.length > 0 && (
        <SectionCard title="Resolved" sub="Spends outside Purser by keys that can no longer act">
          <ul className="rows">{resolved.map((a) => row(a, false))}</ul>
        </SectionCard>
      )}

      {alerts.refused.length > 0 && (
        <SectionCard title="Refused by QoreChain" sub="Session-key attempts outside Purser that the chain stopped; nothing moved">
          <ul className="rows">
            {alerts.refused.map((a) => (
              <li key={`${a.txHash}-${a.pubkey}`} className="row-item">
                <span className="row-icon ok">
                  <Icon d={ICONS.shield} size={18} />
                </span>
                <span className="row-main">
                  <span className="row-title">{a.amountUqor > 0n ? `${formatQor(a.amountUqor)} refused` : "Call refused"}</span>
                  <span className="row-meta">
                    <span>{a.reason ?? "Refused by the session key’s rule"}</span>
                    <When date={a.time} />
                    <a href={explorerTx(a.txHash)} target="_blank" rel="noreferrer">
                      Transaction
                    </a>
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </SectionCard>
      )}

      <Note tone="brand">
        <strong>Why these can happen</strong>
        <span>
          QoreChain’s spending rule limits which contracts a session key may call, but a plain value transfer carries no contract call, so it is bounded
          only by your per-payment cap, daily cap and expiry. A healthy Purser agent never does this. Checked in your latest 50 transactions.{" "}
          <Link to="/how-it-works#limits">Read the honest limits</Link> or <Link to={href("/app/agents")}>review your agents</Link>.
        </span>
      </Note>
    </>
  );
}
