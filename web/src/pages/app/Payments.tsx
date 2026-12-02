import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { namesFrom, OwnerPage, type OwnerCtx } from "../../components/AppBits";
import { Empty, Icon, ICONS, LoadError, Skeleton } from "../../components/Bits";
import { useAppHref } from "../../components/Owner";
import { evmToQor } from "../../lib/address";
import { GUARD } from "../../lib/config";
import { downloadText, toCsv } from "../../lib/csv";
import { formatDateTime, formatQor, formatWei, fromUnix, qorInput, weiToUqor } from "../../lib/format";
import { useAgentViews, useAllPayments } from "../../lib/queries";

const PAGE = 20;
const ZERO = `0x${"0".repeat(64)}`;

/** yyyy-mm-dd (local) → unix seconds at the start (or end) of that day. */
const dayBound = (s: string, end: boolean) => {
  const [y, m, d] = s.split("-").map(Number);
  return Math.floor(new Date(y, m - 1, d, end ? 23 : 0, end ? 59 : 0, end ? 59 : 0).getTime() / 1000);
};

export function Payments() {
  return (
    <OwnerPage
      title="Payments"
      description="Every payment your agents made through the Purser contract, with a receipt for each. Read from the contract’s records."
      gateReason="Connect QoreX to see the payments your agents made."
    >
      {(ctx) => <PaymentList {...ctx} />}
    </OwnerPage>
  );
}

function PaymentList({ owner }: OwnerCtx) {
  const href = useAppHref();
  const navigate = useNavigate();
  const { agents } = useAgentViews(owner);
  const payments = useAllPayments(owner);
  const names = namesFrom(agents.data);
  const [agent, setAgent] = useState("");
  const [payee, setPayee] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);

  const all = payments.data?.payments ?? [];
  const agentOptions = useMemo(() => [...new Set(all.map((p) => p.agent))], [all]);
  const payeeOptions = useMemo(() => [...new Set(all.map((p) => p.payee))], [all]);

  const filtered = useMemo(() => {
    const lo = from ? dayBound(from, false) : undefined;
    const hi = to ? dayBound(to, true) : undefined;
    const q = query.trim().toLowerCase();
    return all.filter(
      (p) =>
        (!agent || p.agent === agent) &&
        (!payee || p.payee === payee) &&
        (lo === undefined || Number(p.at) >= lo) &&
        (hi === undefined || Number(p.at) <= hi) &&
        (!q || p.purpose.toLowerCase().includes(q) || p.intentId.toLowerCase().includes(q)),
    );
  }, [all, agent, payee, from, to, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const current = Math.min(page, pages - 1);
  const shown = filtered.slice(current * PAGE, current * PAGE + PAGE);
  const totalUqor = filtered.reduce((s, p) => s + weiToUqor(p.amount), 0n);
  const filteredOn = !!(agent || payee || from || to || query);

  const exportCsv = () => {
    const csv = toCsv(
      ["time_utc", "amount_qor", "payee", "payee_label", "agent", "agent_name", "purpose", "invoice_ref", "payment_id"],
      filtered.map((p) => [
        fromUnix(p.at).toISOString(),
        qorInput(weiToUqor(p.amount)),
        evmToQor(p.payee),
        names.payees[p.payee] ?? "",
        evmToQor(p.agent),
        names.agents[p.agent] ?? "",
        p.purpose,
        p.ref === ZERO ? "" : p.ref,
        p.intentId,
      ]),
    );
    downloadText(`purser-payments-${owner.address.slice(0, 10)}-${new Date().toISOString().slice(0, 10)}.csv`, csv);
  };

  const reset = () => {
    setAgent("");
    setPayee("");
    setFrom("");
    setTo("");
    setQuery("");
    setPage(0);
  };

  if (!GUARD.address) {
    return (
      <div className="card">
        <Empty icon={ICONS.receipt} title="Payments appear once the contract is deployed" />
      </div>
    );
  }

  return (
    <section className="card" aria-label="Payment history">
      <div className="card-head">
        <div className="stack-sm" style={{ gap: 2 }}>
          <h2 className="card-title">
            {payments.data ? `${payments.data.total.toLocaleString()} payment${payments.data.total === 1n ? "" : "s"}` : "Payment history"}
          </h2>
          <span className="card-sub">
            {payments.data
              ? filteredOn
                ? `${filtered.length} match, ${formatQor(totalUqor)} in total`
                : `${formatQor(totalUqor)} paid in total${payments.data.total > BigInt(all.length) ? `, latest ${all.length} shown` : ""}`
              : "Loading from the contract…"}
          </span>
        </div>
        <button className="btn secondary sm" onClick={exportCsv} disabled={!filtered.length}>
          <Icon d={ICONS.download} size={15} />
          Export CSV
        </button>
      </div>

      <form className="toolbar" onSubmit={(e) => e.preventDefault()} aria-label="Filter payments">
        <div className="field">
          <label htmlFor="f-agent">Agent</label>
          <select
            id="f-agent"
            className="select"
            value={agent}
            onChange={(e) => {
              setAgent(e.target.value);
              setPage(0);
            }}
          >
            <option value="">All agents</option>
            {agentOptions.map((a) => (
              <option key={a} value={a}>
                {names.agent(a)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="f-payee">Payee</label>
          <select
            id="f-payee"
            className="select"
            value={payee}
            onChange={(e) => {
              setPayee(e.target.value);
              setPage(0);
            }}
          >
            <option value="">All payees</option>
            {payeeOptions.map((a) => (
              <option key={a} value={a}>
                {names.payee(a)}
              </option>
            ))}
          </select>
        </div>
        <div className="field" style={{ maxWidth: 170 }}>
          <label htmlFor="f-from">From</label>
          <input
            id="f-from"
            type="date"
            className="input"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setPage(0);
            }}
          />
        </div>
        <div className="field" style={{ maxWidth: 170 }}>
          <label htmlFor="f-to">To</label>
          <input
            id="f-to"
            type="date"
            className="input"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setPage(0);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="f-q">Purpose or payment id</label>
          <input
            id="f-q"
            className="input"
            placeholder="Search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
        </div>
        {filteredOn && (
          <button type="button" className="btn ghost sm" onClick={reset}>
            Clear
          </button>
        )}
      </form>

      {payments.isError ? (
        <LoadError title="Could not read payments from the contract" error={payments.error} onRetry={() => void payments.refetch()} />
      ) : !payments.data ? (
        <div className="card-body stack-sm" aria-busy="true" aria-label="Loading payments">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={22} width={`${96 - i * 8}%`} />
          ))}
        </div>
      ) : all.length === 0 ? (
        <Empty icon={ICONS.receipt} title="No payments yet">
          <p>When your agent pays an allowed payee, the payment and its receipt appear here.</p>
        </Empty>
      ) : filtered.length === 0 ? (
        <Empty icon={ICONS.search} title="No payments match these filters">
          <span className="row">
            <button className="btn secondary sm" onClick={reset}>
              Clear filters
            </button>
          </span>
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Payee</th>
                <th>Purpose</th>
                <th>Agent</th>
                <th className="right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const to = href(`/app/payments/${p.intentId}`);
                return (
                  <tr
                    key={p.intentId}
                    className="clickable"
                    onClick={() => navigate(to)}
                    onKeyDown={(e) => e.key === "Enter" && navigate(to)}
                    tabIndex={0}
                    aria-label={`Receipt: ${formatWei(p.amount)} to ${names.payee(p.payee)}`}
                  >
                    <td className="nowrap small">{formatDateTime(fromUnix(p.at))}</td>
                    <td>
                      <div className="cell-title">{names.payees[p.payee] ?? "Payee"}</div>
                      <div className="hash">{`${p.payee.slice(0, 8)}…${p.payee.slice(-6)}`}</div>
                    </td>
                    <td style={{ minWidth: 180 }}>{p.purpose}</td>
                    <td className="small">{names.agent(p.agent)}</td>
                    <td className="right amount">{formatWei(p.amount)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {filtered.length > PAGE && (
        <nav className="pagination" aria-label="Pages">
          <span>
            {current * PAGE + 1}–{Math.min(filtered.length, current * PAGE + PAGE)} of {filtered.length}
          </span>
          <span className="row">
            <button className="btn secondary sm" onClick={() => setPage(current - 1)} disabled={current === 0}>
              Previous
            </button>
            <span>
              Page {current + 1} of {pages}
            </span>
            <button className="btn secondary sm" onClick={() => setPage(current + 1)} disabled={current >= pages - 1}>
              Next
            </button>
          </span>
        </nav>
      )}
    </section>
  );
}
