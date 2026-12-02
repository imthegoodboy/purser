import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ActivityFeed } from "../components/Activity";
import { AgentCard, agentTitle } from "../components/AgentCard";
import { Empty, Icon, ICONS, Note, NotDeployed, Skeleton } from "../components/Bits";
import { OwnerGate, ReadOnlyBanner, useOwner, useOwnerBasics, type Owner } from "../components/Owner";
import { buildAgentViews, fetchOwnerChainState } from "../lib/agents";
import { shortAddress } from "../lib/address";
import { explorerAddress, explorerTx, GUARD, LIMITS, NETWORK } from "../lib/config";
import { errorText, formatDateTime, formatQor, fromUnix, plural } from "../lib/format";
import type { SessionKey } from "../lib/agents";
import { paymentsToday } from "../lib/guard";

export function Console() {
  const { owner, readOnly, connected } = useOwner();
  return (
    <div className="wrap page">
      <header className="page-head">
        <div className="row between">
          <div className="stack-sm">
            <h1 className="title">Console</h1>
            <p className="muted">Your agents, their limits and what they did. Everything here is read from QoreChain.</p>
          </div>
          {owner && !readOnly && (
            <Link className="btn" to="/app/link">
              <Icon d={ICONS.plus} size={18} />
              Link an agent
            </Link>
          )}
        </div>
      </header>
      {!owner ? <OwnerGate reason="Connect QoreX to see the agents linked to your account and to manage them." /> : <Dashboard owner={owner} readOnly={readOnly} connected={connected} />}
    </div>
  );
}

function Dashboard({ owner, readOnly, connected }: { owner: Owner; readOnly: boolean; connected?: Owner }) {
  const qc = useQueryClient();
  const { balance, pqc } = useOwnerBasics(owner);
  const chain = useQuery({ queryKey: ["owner-chain", owner.address], queryFn: () => fetchOwnerChainState(owner.address), refetchInterval: 30_000 });
  const agents = useQuery({
    queryKey: ["agents", owner.address, chain.dataUpdatedAt],
    queryFn: () => buildAgentViews(owner.evm, chain.data!),
    enabled: !!chain.data,
  });
  const today = useQuery({
    queryKey: ["today", owner.address],
    queryFn: () => paymentsToday(owner.evm),
    enabled: GUARD.address !== null,
    refetchInterval: 30_000,
  });

  const [revoked, setRevoked] = useState<string>();
  const refresh = (revokedTx?: string) => {
    if (revokedTx) setRevoked(revokedTx);
    void qc.invalidateQueries({ queryKey: ["owner-chain", owner.address] });
    void qc.invalidateQueries({ queryKey: ["activity", owner.address] });
    void qc.invalidateQueries({ queryKey: ["today", owner.address] });
  };

  const rule = chain.data?.activeRule;
  const all = agents.data ?? [];
  // Keys that name no agent and no longer work are history: list them compactly.
  const past = all.filter((v) => !v.agent && (v.status === "expired" || v.status === "revoked"));
  const views = all.filter((v) => !past.includes(v));
  const activeCount = views.filter((v) => v.status === "active").length;
  const names = Object.fromEntries(views.filter((v) => v.agent).map((v) => [v.agent!, agentTitle(v)]));
  const payeeLabels = Object.fromEntries(views.flatMap((v) => v.payees.map((p) => [p.payee, p.label])));

  return (
    <div className="stack-lg">
      {readOnly && <ReadOnlyBanner owner={owner} connected={connected} />}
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
      <NotDeployed what="Agent policies, payments and notes need it; session keys and your messages below are live." />

      <div className="tiles">
        <div className="card tile">
          <span className="tile-label">Balance</span>
          <span className="tile-value">{balance.data !== undefined ? formatQor(balance.data, { maxDecimals: 3 }) : balance.isError ? "Unavailable" : <Skeleton width="70%" height={26} />}</span>
          <span className="tile-foot">
            <a href={explorerAddress(owner.address)} target="_blank" rel="noreferrer" className="hash">
              {shortAddress(owner.address, 10, 6)}
            </a>
          </span>
        </div>
        <div className="card tile">
          <span className="tile-label">Post-quantum key</span>
          <span className="tile-value">
            {pqc.data ? (pqc.data.registered ? "ML-DSA-87" : "Not registered") : pqc.isError ? "Unavailable" : <Skeleton width="60%" height={26} />}
          </span>
          <span className="tile-foot">
            {pqc.data?.registered
              ? `Registered on chain, ${((pqc.data.publicKey.length - 2) / 2).toLocaleString()}-byte key`
              : pqc.data
                ? "Finish QoreX’s post-quantum setup to sign policies"
                : " "}
          </span>
        </div>
        <div className="card tile">
          <span className="tile-label">Agents</span>
          <span className="tile-value">{agents.data ? `${activeCount} active` : chain.isError ? "Unavailable" : <Skeleton width="50%" height={26} />}</span>
          <span className="tile-foot">{agents.data ? `${views.length} shown, ${plural(past.length, "past key")}` : " "}</span>
        </div>
        <div className="card tile">
          <span className="tile-label">Chain limits for agent keys</span>
          <span className="tile-value">
            {chain.data ? (rule ? `${formatQor(rule.perTxLimit, { unit: false })} / ${formatQor(rule.dailyLimit)}` : "None") : chain.isError ? "Unavailable" : <Skeleton width="70%" height={26} />}
          </span>
          <span className="tile-foot">{chain.data ? (rule ? `per payment / per UTC day, rule “${rule.id}”` : "No spending rule on this account") : " "}</span>
        </div>
      </div>

      {pqc.data && !pqc.data.registered && !readOnly && (
        <Note tone="warn">
          <strong>This account has no ML-DSA-87 key registered on QoreChain.</strong>
          <span>QoreX registers it with a small transaction during its post-quantum setup. You need it to sign payee policies and messages.</span>
        </Note>
      )}
      {chain.data && rule && rule.id !== LIMITS.ruleId && (
        <Note tone="warn">
          The first enabled spending rule on this account is “{rule.id}”, not QoreGuard’s. The chain applies it to every agent key. Linking an
          agent here puts QoreGuard’s rule first.
        </Note>
      )}

      <section className="stack" aria-labelledby="agents-title">
        <div className="row between">
          <h2 className="subheading" id="agents-title">
            Agents
          </h2>
          {chain.data && (
            <span className="xs faint">
              Session keys from x/abstractaccount, policies from the QoreGuard contract
            </span>
          )}
        </div>
        {chain.isError || agents.isError ? (
          <div className="card">
            <Empty icon={ICONS.alert} title="Could not read your agents from QoreChain">
              <span className="small">{errorText(chain.error ?? agents.error)}</span>
              <button className="btn secondary small" onClick={() => void chain.refetch()}>
                Try again
              </button>
            </Empty>
          </div>
        ) : !agents.data ? (
          <div className="card stack" aria-busy="true">
            <Skeleton width="40%" height={20} />
            <div className="agent-limits">
              <Skeleton height={56} />
              <Skeleton height={56} />
              <Skeleton height={56} />
            </div>
            <Skeleton height={12} />
          </div>
        ) : views.length === 0 && past.length === 0 ? (
          <div className="card">
            <Empty icon={ICONS.bot} title="No agents linked to this account yet">
              <span className="small">
                Install the QoreGuard MCP server, run <code>qoreguard link-code</code>, and paste the code here. Your agent gets a session key
                with limits you choose.
              </span>
              <span className="row" style={{ justifyContent: "center", marginTop: 6 }}>
                {!readOnly && (
                  <Link className="btn" to="/app/link">
                    Link an agent
                  </Link>
                )}
                <Link className="btn secondary" to="/mcp">
                  Install guide
                </Link>
              </span>
            </Empty>
          </div>
        ) : (
          <>
          {views.map((v) => (
            <AgentCard
              key={v.agent ?? v.keys[0]?.pubkeyHex}
              view={v}
              owner={owner.address}
              rule={rule}
              today={today.data}
              readOnly={readOnly}
              onChanged={refresh}
            />
          ))}
          {past.length > 0 && <PastKeys keys={past.flatMap((v) => v.keys)} />}
          </>
        )}
      </section>

      <ActivityFeed owner={owner.address} ownerEvm={owner.evm} names={names} payeeLabels={payeeLabels} />

      <p className="xs faint">
        Read live from {NETWORK.rest.replace("https://", "")} and {NETWORK.evmRpc.replace("https://", "")}. Refreshes every 30 seconds.
      </p>
    </div>
  );
}

function PastKeys({ keys }: { keys: SessionKey[] }) {
  return (
    <details className="card list-card">
      <summary className="row between" style={{ padding: "16px clamp(18px, 3vw, 24px)", cursor: "pointer" }}>
        <span className="card-title">Expired and revoked session keys</span>
        <span className="tag">{keys.length}</span>
      </summary>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th style={{ paddingLeft: "clamp(18px, 3vw, 24px)" }}>Label</th>
              <th>Key</th>
              <th>State</th>
              <th>Until</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.pubkeyHex}>
                <td style={{ paddingLeft: "clamp(18px, 3vw, 24px)" }}>{k.name || k.label || "Unnamed"}</td>
                <td className="hash">{k.pubkeyHex.slice(0, 10)}…</td>
                <td>{k.revoked ? "Revoked" : "Expired"}</td>
                <td className="small">{formatDateTime(fromUnix(k.expiryUnix))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
