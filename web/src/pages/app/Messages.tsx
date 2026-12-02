import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { namesFrom, OwnerPage, SectionCard, type OwnerCtx } from "../../components/AppBits";
import { Empty, ICONS, LoadError, Segmented, SkeletonList } from "../../components/Bits";
import { Composer } from "../../components/Composer";
import { explorerTx, GUARD } from "../../lib/config";
import { formatDate, formatTime, fromUnix } from "../../lib/format";
import type { NoteRecord } from "../../lib/guard";
import type { OwnerMessage } from "../../lib/messages";
import { useAgentViews, useMessages, useNotes } from "../../lib/queries";

type Item = { kind: "mine"; at: number; m: OwnerMessage } | { kind: "note"; at: number; n: NoteRecord };
type Filter = "all" | "mine" | "note";

export function Messages() {
  return (
    <OwnerPage
      title="Messages"
      description="Your signed instructions to your agents and the notes they sign back, in one timeline. Both directions are verified on chain."
      gateReason="Connect QoreX to read and send messages to your agents."
    >
      {(ctx) => <Timeline {...ctx} />}
    </OwnerPage>
  );
}

function Timeline({ owner, readOnly }: OwnerCtx) {
  const messages = useMessages(owner);
  const notes = useNotes(owner);
  const { agents } = useAgentViews(owner);
  const names = namesFrom(agents.data);
  const [filter, setFilter] = useState<Filter>("all");
  const [limit, setLimit] = useState(30);

  const items = useMemo(() => {
    const out: Item[] = [];
    for (const m of messages.data ?? []) out.push({ kind: "mine", at: Math.floor(m.time.getTime() / 1000), m });
    for (const n of notes.data ?? []) out.push({ kind: "note", at: Number(n.at), n });
    return out.filter((i) => filter === "all" || i.kind === filter).sort((a, b) => b.at - a.at);
  }, [messages.data, notes.data, filter]);
  const shown = items.slice(0, limit).reverse();
  const loading = messages.isLoading || (GUARD.address !== null && notes.isLoading);
  const failed = messages.isError || notes.isError;

  let lastDay = "";
  return (
    <SectionCard
      title="Conversation"
      sub={`${messages.data?.length ?? 0} instructions from you, ${notes.data?.length ?? 0} notes from your agents`}
      action={
        <Segmented<Filter>
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            ["all", "All"],
            ["mine", "Your instructions"],
            ["note", "Agent notes"],
          ]}
        />
      }
    >
      {failed && (
        <div className="card-body" style={{ paddingBottom: 0 }}>
          <LoadError
            title="Part of the conversation could not be read from QoreChain"
            onRetry={() => {
              void messages.refetch();
              void notes.refetch();
            }}
          />
        </div>
      )}
      {loading ? (
        <SkeletonList rows={3} />
      ) : items.length === 0 ? (
        <Empty icon={ICONS.message} title={filter === "note" ? "No notes from your agents yet" : "No messages yet"}>
          <p>
            {filter === "note"
              ? "Agents report back with send_note: each note is signed with the agent’s ML-DSA-87 key and verified by the contract."
              : "Write your first instruction below. Your agents read it with read_owner_messages and act only on what you signed."}
          </p>
        </Empty>
      ) : (
        <div className="thread" aria-live="polite">
          {items.length > limit && (
            <button className="btn ghost sm" style={{ alignSelf: "center" }} onClick={() => setLimit((l) => l + 30)}>
              Show older
            </button>
          )}
          {shown.map((i) => {
            const d = fromUnix(i.at);
            const day = formatDate(d);
            const sep = day !== lastDay;
            lastDay = day;
            return (
              <div key={i.kind === "mine" ? i.m.txHash : i.n.noteId} className="stack-sm" style={{ gap: 14 }}>
                {sep && <span className="day-sep">{day}</span>}
                {i.kind === "mine" ? (
                  <div className="bubble-row mine">
                    <div className="bubble">
                      <span className="bubble-who">You, to your agents</span>
                      <span className="bubble-text">{i.m.text}</span>
                      <span className="bubble-meta">
                        <time dateTime={d.toISOString()}>{formatTime(d)}</time>
                        {i.m.pqcVerified ? <span className="ok-text strong">ML-DSA-87 verified by chain</span> : <span className="warn-text">Not PQC-verified</span>}
                        <a href={explorerTx(i.m.txHash)} target="_blank" rel="noreferrer">
                          Transaction
                        </a>
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="bubble-row">
                    <div className="bubble">
                      <span className="bubble-who">{names.agent(i.n.agent)}</span>
                      <span className="bubble-text">{i.n.text}</span>
                      <span className="bubble-meta">
                        <time dateTime={d.toISOString()}>{formatTime(d)}</time>
                        <span>Signed by the agent, verified by the contract</span>
                        <Link to={`/app/verify?q=${i.n.noteId}`}>Verify</Link>
                      </span>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="composer">
        <Composer owner={owner.address} readOnly={readOnly} />
      </div>
    </SectionCard>
  );
}
