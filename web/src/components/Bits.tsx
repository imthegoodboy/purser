import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { GUARD } from "../lib/config";

/* ───────────── icons (24px grid, stroke) ───────────── */
export const ICONS = {
  shield: <path d="M12 3l7 3v6c0 4.4-3 8-7 9-4-1-7-4.6-7-9V6l7-3z" />,
  shieldCheck: <path d="M12 3l7 3v6c0 4.4-3 8-7 9-4-1-7-4.6-7-9V6l7-3z M9 12l2 2 4-4" />,
  key: <path d="M15 7a4 4 0 1 1-3.9 5H9v2H7v2H4v-3l6.1-6.1A4 4 0 0 1 15 7z M16 9h.01" />,
  lock: <path d="M6 11h12v9H6z M8 11V8a4 4 0 0 1 8 0v3" />,
  file: <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5z M14 3v5h5 M9 13h6 M9 17h4" />,
  pen: <path d="M4 20h4L19 9l-4-4L4 16v4z M13.5 6.5l4 4" />,
  check: <path d="M5 12l4 4 10-10" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  arrowRight: <path d="M5 12h14 M13 6l6 6-6 6" />,
  send: <path d="M4 12l16-8-6 16-2.5-6.5L4 12z" />,
  message: <path d="M4 5h16v11H9l-5 4V5z" />,
  note: <path d="M5 4h14v12l-4 4H5V4z M15 20v-4h4 M8 9h8 M8 13h5" />,
  coins: <path d="M12 7c4 0 7-1.3 7-3s-3-3-7-3-7 1.3-7 3 3 3 7 3z M5 4v6c0 1.7 3 3 7 3s7-1.3 7-3V4 M5 10v6c0 1.7 3 3 7 3s7-1.3 7-3v-6" />,
  bot: <path d="M8 8h8a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3v-5a3 3 0 0 1 3-3z M12 4v4 M9.5 13h.01 M14.5 13h.01" />,
  terminal: <path d="M4 5h16v14H4z M7 9l3 3-3 3 M12 15h5" />,
  search: <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M20 20l-4-4" />,
  clock: <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2" />,
  power: <path d="M12 3v8 M7 6.3a7 7 0 1 0 10 0" />,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  alert: <path d="M12 4l9 16H3l9-16z M12 10v4 M12 17h.01" />,
  plus: <path d="M12 5v14M5 12h14" />,
  trash: <path d="M5 7h14 M10 11v6 M14 11v6 M6 7l1 13h10l1-13 M9 7V4h6v3" />,
  external: <path d="M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6" />,
  globe: <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z" />,
  chip: <path d="M7 7h10v10H7z M10 3v4 M14 3v4 M10 17v4 M14 17v4 M3 10h4 M3 14h4 M17 10h4 M17 14h4" />,
};

export function Icon({ d, size = 20 }: { d: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {d}
    </svg>
  );
}

/** The QoreGuard mark: a plain shield with a check. */
export function Mark({ size }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden>
      <path d="M16 2.5l11 4.2v8.6c0 6.9-4.6 12.3-11 14.2-6.4-1.9-11-7.3-11-14.2V6.7l11-4.2z" fill="var(--brand)" />
      <path d="M10.5 16.2l3.7 3.7 7.3-7.6" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  return [
    copied,
    (text: string) => {
      void navigator.clipboard?.writeText(text).then(() => {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1400);
      });
    },
  ];
}

export function Hash({ value, label, href, short }: { value: string; label?: string; href?: string; short?: boolean }) {
  const [copied, copy] = useCopy();
  const shown = short && value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;
  return (
    <span className="hash-line">
      {label && <span className="hash-label">{label}</span>}
      {href ? (
        <a className="hash" href={href} target="_blank" rel="noreferrer" title={value}>
          {shown}
        </a>
      ) : (
        <span className="hash" title={value}>
          {shown}
        </span>
      )}{" "}
      <button className="link-btn copy-btn" onClick={() => copy(value)} aria-label={`Copy ${label ?? "value"}`}>
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}

export type Tone = "ok" | "warn" | "bad" | "brand" | "neutral";

export function Pill({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`status ${tone === "neutral" ? "" : tone}`}>
      <span className="glyph" aria-hidden />
      {children}
    </span>
  );
}

/** A check mark whose stroke draws itself. */
export function Tick({ size = 13 }: { size?: number }) {
  return (
    <svg className="tick-svg" width={size} height={size} viewBox="0 0 14 14" aria-hidden>
      <path d="M2.5 7.4l2.9 2.9 6.1-6.6" pathLength={1} />
    </svg>
  );
}

export type StepState = "pending" | "active" | "done" | "failed";

export function Steps({ steps }: { steps: Array<{ title: string; detail?: ReactNode; state: StepState }> }) {
  return (
    <ol className="steps" aria-live="polite">
      {steps.map((s, i) => (
        <li key={i} className={`step ${s.state}`}>
          <span className="marker" aria-hidden>
            {s.state === "done" ? <Tick /> : s.state === "failed" ? "!" : i + 1}
          </span>
          <div>
            <div className="step-title">
              {s.title}
              <span className="visually-hidden">
                {s.state === "done" ? " (done)" : s.state === "active" ? " (in progress)" : s.state === "failed" ? " (failed)" : ""}
              </span>
            </div>
            {s.detail && <div className="step-detail">{s.detail}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function Skeleton({ width = "100%", height = 16 }: { width?: number | string; height?: number }) {
  return <span className="skeleton" style={{ width, height }} aria-hidden />;
}

export function SkeletonRows({ rows = 3 }: { rows?: number }) {
  return (
    <div className="stack-sm" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} height={18} width={`${92 - i * 14}%`} />
      ))}
    </div>
  );
}

export function Note({ tone, children, role }: { tone?: "ok" | "bad" | "warn" | "brand"; children: ReactNode; role?: "alert" | "status" }) {
  return (
    <div className={`note ${tone ?? ""}`} role={role}>
      <div className="note-body">{children}</div>
    </div>
  );
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon d={icon} />
      </span>
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/** Spent vs limit, as a bar. */
export function Meter({ label, value, max, valueText, foot }: { label: string; value: bigint; max: bigint; valueText: string; foot?: ReactNode }) {
  const pct = max > 0n ? Math.min(100, Number((value * 10_000n) / max) / 100) : 0;
  const tone = pct >= 100 ? "bad" : pct >= 80 ? "warn" : "";
  return (
    <div className="meter">
      <div className="meter-top">
        <span className="label">{label}</span>
        <span className="value">{valueText}</span>
      </div>
      <div className="meter-track" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
        <div className={`meter-fill ${tone}`} style={{ width: `${pct}%` }} />
      </div>
      {foot && <div className="xs faint">{foot}</div>}
    </div>
  );
}

export function CodeBlock({ code, label }: { code: string; label?: string }) {
  const [copied, copy] = useCopy();
  return (
    <div className="code-block">
      <pre className="code" aria-label={label}>
        {code}
      </pre>
      <button className="copy" onClick={() => copy(code)} aria-label={`Copy ${label ?? "code"}`}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** Shown wherever a page needs the contract while it is not deployed. */
export function NotDeployed({ what }: { what: string }) {
  if (GUARD.address) return null;
  return (
    <Note tone="warn" role="status">
      <strong>The QoreGuard contract is not deployed yet.</strong>
      <span>
        {what} The rest of the page reads live chain data. See <Link to="/mcp">the install guide</Link> to get your agent ready meanwhile.
      </span>
    </Note>
  );
}

/** A modal confirmation with focus kept inside and Escape to close. */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  tone = "danger",
  busy,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  tone?: "danger" | "primary";
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("button.cancel")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
      if (e.key === "Tab" && ref.current) {
        const items = [...ref.current.querySelectorAll<HTMLElement>("button, a[href], input, textarea")].filter((el) => !el.hasAttribute("disabled"));
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [busy, onClose]);
  return (
    <div className="dialog-veil" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" ref={ref}>
        <h2 id="dialog-title">{title}</h2>
        <div className="stack" style={{ gap: 12 }}>
          {children}
        </div>
        <div className="dialog-actions">
          <button className="btn secondary cancel" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className={`btn ${tone === "danger" ? "danger" : ""}`} onClick={onConfirm} disabled={busy}>
            {busy && <span className="spinner" aria-hidden />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
