import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Hex } from "viem";
import { namesFrom, OwnerPage, SectionCard, When, type OwnerCtx } from "../../components/AppBits";
import { Empty, Icon, ICONS, LoadError, Note, Pill, SkeletonList, Steps, type StepState } from "../../components/Bits";
import { useNow } from "../../components/Motion";
import { approveMemo, declineMemo, STATUS_TEXT, STATUS_TONE, type ApprovalRequest } from "../../lib/approvals";
import { waitForNativeTx } from "../../lib/chain";
import { explorerAddress, explorerTx } from "../../lib/config";
import { contractErrorText } from "../../lib/errors";
import { errorText, formatCountdown, formatWei } from "../../lib/format";
import { assertAccount, signMemo, WalletError } from "../../lib/qorex";
import { useAgentViews, useApprovals } from "../../lib/queries";
import { relayDecision, RelayError } from "../../lib/relayClient";

export function Approvals() {
  return (
    <OwnerPage
      title="Approvals"
      description="Payments above your approval threshold wait here. Your agent asked with its ML-DSA-87 key; you approve or decline with yours, in QoreX."
      gateReason="Connect QoreX to approve or decline your agents’ larger payments."
    >
      {(ctx) => <ApprovalList {...ctx} />}
    </OwnerPage>
  );
}

function ApprovalList({ owner, readOnly }: OwnerCtx) {
  const { q, all, pending, available } = useApprovals(owner);
  const { agents } = useAgentViews(owner);
  const names = namesFrom(agents.data);
  const history = all.filter((r) => r.status !== "pending");

  if (!available) {
    return (
      <>
        <div className="card">
          <Empty icon={ICONS.shieldCheck} title="Approvals arrive with Purser contract v2">
            <p>
              The contract deployed today has no approval requests yet. When v2 is live, you can set “Ask me to approve payments above …” in a payee
              policy, and requests appear here for you to approve in QoreX.
            </p>
          </Empty>
        </div>
        <HowApprovalsWork />
      </>
    );
  }

  return (
    <>
      <SectionCard title="Waiting for you" sub={pending.length ? `${pending.length} request${pending.length === 1 ? "" : "s"}` : undefined}>
        {q.isError ? (
          <LoadError title="Could not read approval requests" error={q.error} onRetry={() => void q.refetch()} />
        ) : q.isLoading ? (
          <SkeletonList rows={2} />
        ) : pending.length === 0 ? (
          <Empty icon={ICONS.check} title="Nothing to approve">
            <p>When an agent asks to pay more than your approval threshold, the request shows up here.</p>
          </Empty>
        ) : (
          <ul className="rows">
            {pending.map((r) => (
              <PendingRow key={r.id} r={r} owner={owner.address} ownerEvm={owner.evm} readOnly={readOnly} agentName={names.agent(r.agent)} payeeName={names.payee(r.payee)} />
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard title="History" sub="Approved, declined, paid and expired requests">
        {q.isLoading ? (
          <SkeletonList rows={2} />
        ) : history.length === 0 ? (
          <Empty icon={ICONS.clock} title="No past requests" />
        ) : (
          <ul className="rows">
            {history.map((r) => (
              <li key={r.id} className="row-item">
                <span className="row-main">
                  <span className="row-title">
                    {formatWei(r.amount)} to {names.payee(r.payee)}
                  </span>
                  <span className="row-meta">
                    <span>“{r.purpose}”</span>
                    <span>by {names.agent(r.agent)}</span>
                    {r.createdAt !== undefined && <When unix={r.createdAt} />}
                  </span>
                </span>
                <span className="row-side">
                  <Pill tone={STATUS_TONE[r.status]}>{STATUS_TEXT[r.status]}</Pill>
                </span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
      <HowApprovalsWork />
    </>
  );
}

function HowApprovalsWork() {
  return (
    <Note tone="brand">
      <strong>How approvals work</strong>
      <span>
        Your agent files the request with its ML-DSA-87 key, so the contract knows it came from the agent. Approving signs a 1 uqor transfer to yourself
        in QoreX whose memo names the request; the relayer delivers it and the contract verifies your ML-DSA-87 signature on chain. The approved payment
        can then go through once, and still has to pass every other limit.
      </span>
    </Note>
  );
}

type Phase = "idle" | "memo" | "wallet" | "including" | "relaying" | "done" | "failed";

function PendingRow({
  r,
  owner,
  ownerEvm,
  readOnly,
  agentName,
  payeeName,
}: {
  r: ApprovalRequest;
  owner: string;
  ownerEvm: `0x${string}`;
  readOnly: boolean;
  agentName: string;
  payeeName: string;
}) {
  const qc = useQueryClient();
  const now = useNow(1000);
  const [kind, setKind] = useState<"approve" | "decline">();
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string>();
  const [txHash, setTxHash] = useState<string>();
  const left = Number(r.expiresAt) - Math.floor(now / 1000);
  const busy = !["idle", "done", "failed"].includes(phase);

  async function decide(k: "approve" | "decline") {
    setKind(k);
    setError(undefined);
    setTxHash(undefined);
    try {
      setPhase("memo");
      await assertAccount(owner);
      const memo = k === "approve" ? await approveMemo(r.id) : await declineMemo(r.id);
      setPhase("wallet");
      const { txHash: hash } = await signMemo(owner, memo);
      setTxHash(hash);
      setPhase("including");
      const tx = await waitForNativeTx(hash, 60_000);
      if (tx.code !== 0) throw new Error(`QoreChain refused the signed transaction (code ${tx.code}).`);
      setPhase("relaying");
      await relayDecision(k, ownerEvm, r.id as Hex, hash);
      setPhase("done");
      void qc.invalidateQueries({ queryKey: ["approvals", owner] });
    } catch (err) {
      setPhase("failed");
      const code = err instanceof RelayError ? err.code : err instanceof WalletError ? err.code : undefined;
      setError(contractErrorText(code) ?? errorText(err));
    }
  }

  const order: Phase[] = ["memo", "wallet", "including", "relaying"];
  const idx = phase === "done" ? 4 : order.indexOf(phase);
  const failedIdx = phase === "failed" ? Math.max(0, order.indexOf(txHash ? "relaying" : "wallet")) : -1;
  const st = (i: number): StepState => (phase === "failed" ? (i === failedIdx ? "failed" : i < failedIdx ? "done" : "pending") : i < idx ? "done" : i === idx ? "active" : "pending");

  return (
    <li className="row-item" style={{ flexDirection: "column", alignItems: "stretch", gap: 12 }}>
      <div className="row between top">
        <div className="row top" style={{ gap: 14, flexWrap: "nowrap", minWidth: 0 }}>
          <span className="row-icon warn">
            <Icon d={ICONS.clock} size={18} />
          </span>
          <div className="row-main">
            <span className="row-title" style={{ fontSize: "1.05rem" }}>
              {formatWei(r.amount)} to {payeeName}
            </span>
            <span className="row-meta">
              <span>“{r.purpose}”</span>
              <span>asked by {agentName}</span>
              <a className="hash" href={explorerAddress(r.payee)} target="_blank" rel="noreferrer">
                {r.payee.slice(0, 8)}…{r.payee.slice(-6)}
              </a>
            </span>
          </div>
        </div>
        <span className={left < 300 ? "small strong warn-text" : "small muted"}>{left > 0 ? `Expires in ${formatCountdown(left)}` : "Expired"}</span>
      </div>
      {!readOnly && phase !== "done" && (
        <div className="row">
          <button className="btn" onClick={() => void decide("approve")} disabled={busy || left <= 0}>
            {busy && kind === "approve" ? <span className="spinner" aria-hidden /> : <Icon d={ICONS.check} size={16} />}
            Approve in QoreX
          </button>
          <button className="btn danger-outline" onClick={() => void decide("decline")} disabled={busy || left <= 0}>
            {busy && kind === "decline" && <span className="spinner" aria-hidden />}
            Decline
          </button>
        </div>
      )}
      {phase !== "idle" && (
        <Steps
          steps={[
            { title: "The contract prepares the memo for this request", state: st(0) },
            { title: `${kind === "decline" ? "Decline" : "Approve"} in QoreX, signed with ML-DSA-87`, state: st(1) },
            {
              title: "Included on QoreChain",
              detail: txHash ? (
                <a href={explorerTx(txHash)} target="_blank" rel="noreferrer">
                  {txHash.slice(0, 16)}…
                </a>
              ) : undefined,
              state: st(2),
            },
            { title: "Verified by the contract", state: st(3) },
          ]}
        />
      )}
      {phase === "done" && (
        <Note tone="ok" role="status">
          {kind === "approve" ? "Approved. The agent can make this payment once." : "Declined. The agent cannot make this payment."}
        </Note>
      )}
      {phase === "failed" && error && (
        <Note tone="bad" role="alert">
          {error}
        </Note>
      )}
    </li>
  );
}
