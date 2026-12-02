import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { namesFrom, PageHeader, SectionCard, type OwnerCtx } from "../../components/AppBits";
import { Empty, Hash, Icon, ICONS, LoadError, Pill, Skeleton } from "../../components/Bits";
import { usePageMeta } from "../../components/Meta";
import { OwnerGate, ReadOnlyBanner, useAppHref, useOwner } from "../../components/Owner";
import { resolvePaymentTxs } from "../../lib/activity";
import { evmToQor } from "../../lib/address";
import { explorerAddress, explorerTx, NETWORK } from "../../lib/config";
import { formatDateTime, formatWei, fromUnix } from "../../lib/format";
import { useAgentViews, useAllPayments } from "../../lib/queries";
import { verifyInput } from "../../lib/verify";

const ZERO = `0x${"0".repeat(64)}`;
const TICK: Record<string, string> = { pass: "✓", fail: "✕", note: "i" };

export function Receipt() {
  usePageMeta("Payment receipt");
  const { intentId } = useParams();
  const { owner, readOnly, connected } = useOwner();
  const href = useAppHref();
  const crumb = (
    <>
      <Link to={href("/app/payments")}>Payments</Link> / Receipt
    </>
  );
  if (!owner) {
    return (
      <>
        <PageHeader title="Payment receipt" crumb={crumb} />
        <OwnerGate reason="Connect QoreX with the account that made this payment, or verify it on the Verify page without a wallet." />
      </>
    );
  }
  return (
    <>
      <PageHeader title="Payment receipt" crumb={crumb} actions={<button className="btn secondary" onClick={() => window.print()}>Print</button>} />
      <div className="stack-lg receipt-page">
        {readOnly && <ReadOnlyBanner owner={owner} connected={connected} />}
        <ReceiptBody owner={owner} readOnly={readOnly} id={(intentId ?? "").toLowerCase()} />
      </div>
    </>
  );
}

function ReceiptBody({ owner, id }: OwnerCtx & { id: string }) {
  const payments = useAllPayments(owner);
  const { agents } = useAgentViews(owner);
  const names = namesFrom(agents.data);
  const p = payments.data?.payments.find((x) => x.intentId.toLowerCase() === id);

  const tx = useQuery({
    queryKey: ["receipt-tx", owner.address, id],
    enabled: !!p,
    staleTime: Infinity,
    queryFn: async () => (await resolvePaymentTxs(owner.address, [p!]))[id] ?? null,
  });
  const verify = useQuery({
    queryKey: ["receipt-verify", id, tx.data],
    enabled: !!p && tx.isFetched,
    staleTime: Infinity,
    retry: 0,
    queryFn: () => verifyInput(tx.data ?? id),
  });

  if (payments.isError) return <LoadError title="Could not read payments from the contract" error={payments.error} onRetry={() => void payments.refetch()} />;
  if (!payments.data)
    return (
      <div className="card card-pad stack" aria-busy="true">
        <Skeleton width={160} height={40} />
        <Skeleton width="60%" height={18} />
        <Skeleton height={120} />
      </div>
    );
  if (!p)
    return (
      <div className="card">
        <Empty icon={ICONS.receipt} title="No payment with this id on this account">
          <p>It may belong to another owner. The Verify page checks any payment id without a wallet.</p>
          <span className="row">
            <Link className="btn secondary sm" to={`/app/verify?q=${id}`}>
              Verify this id
            </Link>
          </span>
        </Empty>
      </div>
    );

  const v = verify.data;
  return (
    <>
      <section className="card">
        <div className="card-body stack" style={{ gap: 8 }}>
          <div className="row between">
            <Pill tone="ok">Paid, recorded by the contract</Pill>
            <span className="small muted">{formatDateTime(fromUnix(p.at))}</span>
          </div>
          <span className="amount-xl">{formatWei(p.amount)}</span>
          <span className="strong" style={{ fontSize: "1.05rem" }}>
            to {names.payees[p.payee] ?? "a payee on your list"}
          </span>
          <span className="muted">“{p.purpose}”</span>
        </div>
        <div className="card-body" style={{ borderTop: "1px solid var(--border)" }}>
          <dl className="kv">
            <dt>Payee</dt>
            <dd>
              <Hash value={evmToQor(p.payee)} href={explorerAddress(p.payee)} short />
            </dd>
            <dt>Paid by agent</dt>
            <dd>
              {names.agents[p.agent] && <span className="strong">{names.agents[p.agent]} </span>}
              <Hash value={evmToQor(p.agent)} href={explorerAddress(p.agent)} short />
            </dd>
            <dt>From account</dt>
            <dd>
              <Hash value={owner.address} href={explorerAddress(owner.address)} short />
            </dd>
            <dt>Payment id (intent)</dt>
            <dd>
              <Hash value={p.intentId} short />
            </dd>
            {p.ref !== ZERO && (
              <>
                <dt>Invoice ref</dt>
                <dd>
                  <Hash value={p.ref} short />
                </dd>
              </>
            )}
            <dt>Transaction</dt>
            <dd>
              {tx.isLoading ? (
                <span className="muted">Looking it up…</span>
              ) : tx.data ? (
                <a className="hash" href={explorerTx(tx.data)} target="_blank" rel="noreferrer">
                  {tx.data.slice(0, 16)}…{tx.data.slice(-8)}
                </a>
              ) : v?.found?.nativeTx || v?.found?.evmTx ? (
                <a className="hash" href={explorerTx((v.found.nativeTx ?? v.found.evmTx)!)} target="_blank" rel="noreferrer">
                  {(v.found.nativeTx ?? v.found.evmTx)!.slice(0, 18)}…
                </a>
              ) : (
                <span className="muted">Not among your latest transactions</span>
              )}
            </dd>
            <dt>Network</dt>
            <dd>QoreChain testnet ({NETWORK.nativeChainId})</dd>
          </dl>
        </div>
      </section>

      <SectionCard
        title="Signatures"
        sub="Re-checked now, in this browser and by QoreChain’s pqcVerify precompile"
        action={
          <Link className="small strong" to={`/app/verify?q=${tx.data ?? p.intentId}`}>
            Open in Verify
          </Link>
        }
      >
        <div className="card-body stack">
          {verify.isLoading || tx.isLoading ? (
            <div className="row small muted" aria-live="polite">
              <span className="spinner" aria-hidden /> Checking the agent’s ML-DSA-87 signature…
            </div>
          ) : verify.isError ? (
            <p className="small muted">The signature could not be re-checked just now: {(verify.error as Error).message}</p>
          ) : v ? (
            <>
              {v.signedText && (
                <div className="stack-sm">
                  <span className="label">Text the agent signed with ML-DSA-87</span>
                  <div className="signed-text">{v.signedText}</div>
                </div>
              )}
              <ul className="checks" aria-live="polite">
                {v.checks.map((c) => (
                  <li key={c.key} className={c.state === "note" ? "info" : c.state}>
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
            </>
          ) : null}
          <p className="xs muted">
            <Icon d={ICONS.info} size={13} /> A recorded payment already passed all three locks: the chain checked the session key’s caps, and the contract
            checked the payee list and this signature before moving any QOR.
          </p>
        </div>
      </SectionCard>
    </>
  );
}
