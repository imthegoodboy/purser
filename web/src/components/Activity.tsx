import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { resolvePaymentTxs } from "../lib/activity";
import { explorerAddress, explorerTx, GUARD } from "../lib/config";
import { formatDateTime, formatRelative, formatWei, fromUnix } from "../lib/format";
import { recentNotes, recentPayments, type NoteRecord, type Payment } from "../lib/guard";
import { ownerMessages, type OwnerMessage } from "../lib/messages";
import { Empty, Icon, ICONS, Pill, SkeletonRows } from "./Bits";

type Item =
  | { kind: "payment"; at: number; p: Payment }
  | { kind: "note"; at: number; n: NoteRecord }
  | { kind: "message"; at: number; m: OwnerMessage };

type Filter = "all" | "payment" | "note" | "message";

const FILTERS: Array<[Filter, string]> = [
  ["all", "All"],
  ["payment", "Payments"],
  ["note", "Agent notes"],
  ["message", "Your messages"],
];

const short = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`;

export function useActivity(owner: string, ownerEvm: Address) {
  const deployed = GUARD.address !== null;
  const contract = useQuery({
    queryKey: ["activity", owner],
    enabled: deployed,
    refetchInterval: 20_000,
    queryFn: async () => {
      const [payments, notes] = await Promise.all([recentPayments(ownerEvm, 0n, 30n), recentNotes(ownerEvm, 0n, 30n)]);
      const txs = await resolvePaymentTxs(owner, payments).catch(() => ({}) as Record<string, string>);
      return { payments, notes, txs };
    },
  });
  const messages = useQuery({ queryKey: ["messages", owner], queryFn: () => ownerMessages(owner), refetchInterval: 30_000 });
  return { contract, messages, deployed };
}

export function ActivityFeed({
  owner,
  ownerEvm,
  agent,
  names,
  payeeLabels,
  only,
  title = "Activity",
}: {
  owner: string;
  ownerEvm: Address;
  /** Show only this agent's payments and notes. */
  agent?: Address;
  names?: Record<string, string>;
  payeeLabels?: Record<string, string>;
  only?: Filter[];
  title?: string;
}) {
  const { contract, messages, deployed } = useActivity(owner, ownerEvm);
  const filters = FILTERS.filter(([f]) => !only || f === "all" || only.includes(f));
  const [filter, setFilter] = useState<Filter>("all");

  const items = useMemo(() => {
    const out: Item[] = [];
    for (const p of contract.data?.payments ?? []) if (!agent || p.agent === agent) out.push({ kind: "payment", at: Number(p.at), p });
    for (const n of contract.data?.notes ?? []) if (!agent || n.agent === agent) out.push({ kind: "note", at: Number(n.at), n });
    for (const m of messages.data ?? []) out.push({ kind: "message", at: Math.floor(m.time.getTime() / 1000), m });
    return out
      .filter((i) => (!only || only.includes(i.kind)) && (filter === "all" || i.kind === filter))
      .sort((a, b) => b.at - a.at);
  }, [contract.data, messages.data, agent, filter, only]);

  const loading = (deployed && contract.isLoading) || messages.isLoading;
  const failed = (deployed && contract.isError) || messages.isError;

  return (
    <section className="card list-card" aria-labelledby={`activity-${agent ?? "all"}`}>
      <div className="card-head">
        <h2 className="card-title" id={`activity-${agent ?? "all"}`}>
          {title}
        </h2>
        {!deployed && <span className="xs faint">Payments and notes appear once the contract is deployed</span>}
      </div>
      {filters.length > 2 && (
        <div className="tabs" role="tablist" aria-label="Filter activity" style={{ padding: "0 clamp(18px, 3vw, 24px)" }}>
          {filters.map(([f, text]) => (
            <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}>
              {text}
            </button>
          ))}
        </div>
      )}
      {failed && (
        <div style={{ padding: "12px clamp(18px, 3vw, 24px) 0" }}>
          <div className="note warn" role="status">
            <div className="note-body">
              <span>Part of the activity could not be read from QoreChain just now.</span>
              <span>
                <button
                  className="link-btn"
                  onClick={() => {
                    void contract.refetch();
                    void messages.refetch();
                  }}
                >
                  Try again
                </button>
              </span>
            </div>
          </div>
        </div>
      )}
      {loading ? (
        <div style={{ padding: "18px clamp(18px, 3vw, 24px) 22px" }}>
          <SkeletonRows rows={4} />
        </div>
      ) : items.length === 0 ? (
        <Empty icon={ICONS.clock} title="Nothing here yet">
          <span className="small">
            {filter === "message"
              ? "Messages you send your agent from QoreX appear here."
              : filter === "note"
                ? "Notes your agent signs and posts appear here."
                : "Payments, agent notes and your messages appear here as they happen on chain."}
          </span>
        </Empty>
      ) : (
        <ul className="ruled" style={{ marginTop: 4 }}>
          {items.slice(0, 40).map((i) => (
            <li key={`${i.kind}-${i.kind === "payment" ? i.p.intentId : i.kind === "note" ? i.n.noteId : i.m.txHash}`}>
              {i.kind === "payment" ? (
                <Row
                  icon={<Icon d={ICONS.coins} size={18} />}
                  title={`Paid ${payeeLabels?.[i.p.payee] ?? short(i.p.payee)}`}
                  meta={[
                    <span key="p">“{i.p.purpose}”</span>,
                    !agent && <span key="a">by {names?.[i.p.agent] ?? short(i.p.agent)}</span>,
                    <When key="t" unix={i.at} />,
                    contract.data?.txs[i.p.intentId.toLowerCase()] ? (
                      <a key="l" href={explorerTx(contract.data.txs[i.p.intentId.toLowerCase()])} target="_blank" rel="noreferrer">
                        Transaction
                      </a>
                    ) : (
                      <a key="l" href={explorerAddress(i.p.payee)} target="_blank" rel="noreferrer">
                        Payee on explorer
                      </a>
                    ),
                    <a key="v" href={`/verify?q=${i.p.intentId}`}>
                      Verify
                    </a>,
                  ]}
                  side={formatWei(i.p.amount)}
                />
              ) : i.kind === "note" ? (
                <Row
                  icon={<Icon d={ICONS.note} size={18} />}
                  tone="neutral"
                  title={i.n.text}
                  meta={[
                    <span key="a">Note from {names?.[i.n.agent] ?? short(i.n.agent)}, ML-DSA-87 verified by the contract</span>,
                    <When key="t" unix={i.at} />,
                    <a key="l" href={explorerAddress(i.n.agent)} target="_blank" rel="noreferrer">
                      Agent on explorer
                    </a>,
                    <a key="v" href={`/verify?q=${i.n.noteId}`}>
                      Verify
                    </a>,
                  ]}
                />
              ) : (
                <Row
                  icon={<Icon d={ICONS.message} size={18} />}
                  tone="ok"
                  title={i.m.text}
                  meta={[
                    <span key="w">You, to your agents</span>,
                    <When key="t" unix={i.at} />,
                    <a key="l" href={explorerTx(i.m.txHash)} target="_blank" rel="noreferrer">
                      Transaction
                    </a>,
                  ]}
                  side={i.m.pqcVerified ? <Pill tone="ok">ML-DSA-87 verified by chain</Pill> : <Pill tone="warn">Not PQC-verified</Pill>}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function When({ unix }: { unix: number }) {
  const d = fromUnix(unix);
  return <time dateTime={d.toISOString()} title={formatDateTime(d)}>{formatRelative(d)}</time>;
}

function Row({ icon, title, meta, side, tone }: { icon: ReactNode; title: string; meta: ReactNode[]; side?: ReactNode; tone?: "ok" | "neutral" }) {
  return (
    <div className="row-item">
      <span className={`row-icon ${tone ?? ""}`}>{icon}</span>
      <div className="row-main">
        <span className="row-title">{title}</span>
        <span className="row-meta">{meta.filter(Boolean)}</span>
      </div>
      {side !== undefined && <span className="row-side">{side}</span>}
    </div>
  );
}
