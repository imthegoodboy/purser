import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Address } from "viem";
import type { AgentView } from "../lib/agents";
import { formatDateTime, formatRelative, fromUnix } from "../lib/format";
import { usePageMeta } from "./Meta";
import { OwnerGate, ReadOnlyBanner, useOwner, type Owner } from "./Owner";

export function PageHeader({ title, description, actions, crumb }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; crumb?: ReactNode }) {
  return (
    <header className="page-header">
      <div style={{ minWidth: 0 }}>
        {crumb && <div className="crumb">{crumb}</div>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export interface OwnerCtx {
  owner: Owner;
  readOnly: boolean;
  connected?: Owner;
}

/** An app page that needs an owner: the gate when none, the read-only banner when viewing someone else. */
export function OwnerPage({
  title,
  description,
  actions,
  gateReason,
  metaDescription,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: (ctx: OwnerCtx) => ReactNode;
  gateReason: string;
  metaDescription?: string;
  children: (ctx: OwnerCtx) => ReactNode;
}) {
  usePageMeta(title, metaDescription);
  const { owner, readOnly, connected } = useOwner();
  const ctx = owner ? { owner, readOnly, connected } : undefined;
  return (
    <>
      <PageHeader title={title} description={description} actions={ctx && actions ? actions(ctx) : undefined} />
      {!ctx ? (
        <OwnerGate reason={gateReason} />
      ) : (
        <div className="stack-lg">
          {ctx.readOnly && <ReadOnlyBanner owner={ctx.owner} connected={ctx.connected} />}
          {children(ctx)}
        </div>
      )}
    </>
  );
}

export function When({ unix, date }: { unix?: number | bigint; date?: Date }) {
  const d = date ?? fromUnix(unix ?? 0);
  return (
    <time dateTime={d.toISOString()} title={formatDateTime(d)}>
      {formatRelative(d)}
    </time>
  );
}

export function agentTitle(v: Pick<AgentView, "name" | "agent">): string {
  if (v.name) return v.name;
  return v.agent ? `Agent ${v.agent.slice(0, 6)}…${v.agent.slice(-4)}` : "Unnamed session key";
}

export const shortAddr = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`;

/** Names for agents and payees, from the owner's agent views. */
export function namesFrom(views: AgentView[] | undefined) {
  const agents: Record<string, string> = {};
  const payees: Record<string, string> = {};
  for (const v of views ?? []) {
    if (v.agent) agents[v.agent] = agentTitle(v);
    for (const p of v.payees) payees[p.payee] = p.label;
  }
  return {
    agents,
    payees,
    agent: (a: Address) => agents[a] ?? shortAddr(a),
    payee: (a: Address) => payees[a] ?? shortAddr(a),
  };
}

export function SectionCard({ title, sub, action, children, id, foot }: { title: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; id?: string; foot?: ReactNode }) {
  return (
    <section className="card" id={id} aria-label={typeof title === "string" ? title : undefined}>
      <div className="card-head">
        <div className="stack-sm" style={{ gap: 2 }}>
          <h2 className="card-title">{title}</h2>
          {sub && <span className="card-sub">{sub}</span>}
        </div>
        {action}
      </div>
      {children}
      {foot && <div className="card-foot">{foot}</div>}
    </section>
  );
}

export function TextLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link className="small strong" to={to}>
      {children}
    </Link>
  );
}
