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
  arrowLeft: <path d="M19 12H5 M11 6l-6 6 6 6" />,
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
  info: <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 11v5 M12 8h.01" />,
  plus: <path d="M12 5v14M5 12h14" />,
  trash: <path d="M5 7h14 M10 11v6 M14 11v6 M6 7l1 13h10l1-13 M9 7V4h6v3" />,
  external: <path d="M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6" />,
  globe: <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z" />,
  chip: <path d="M7 7h10v10H7z M10 3v4 M14 3v4 M10 17v4 M14 17v4 M3 10h4 M3 14h4 M17 10h4 M17 14h4" />,
  grid: <path d="M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z" />,
  receipt: <path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z M9 8h6 M9 12h6 M9 16h3" />,
  bell: <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2z M10 20a2 2 0 0 0 4 0" />,
  store: <path d="M4 9l1.5-5h13L20 9 M4 9h16 M4 9a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0 M5 11v9h14v-9 M10 20v-5h4v5" />,
  pulse: <path d="M3 12h4l2-6 4 12 2-6h6" />,
  download: <path d="M12 4v11 M7 10l5 5 5-5 M5 20h14" />,
  copy: <path d="M9 9h10v11H9z M5 15V4h10" />,
  menu: <path d="M4 7h16 M4 12h16 M4 17h16" />,
  more: <path d="M5 12h.01 M12 12h.01 M19 12h.01" />,
  book: <path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5z M4 19a2 2 0 0 1 2-2h13" />,
  eye: <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" />,
  refresh: <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8 M4 4v4h4 M4 13a8 8 0 0 0 14.3 4.9L20 16 M20 20v-4h-4" />,
  chevronRight: <path d="M9 6l6 6-6 6" />,
  home: <path d="M4 11l8-7 8 7v9h-5v-6H9v6H4v-9z" />,
};

export function Icon({ d, size = 20 }: { d: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {d}
    </svg>
  );
}

/** The Purser mark: a P whose bowl holds a keyhole, on a blue tile. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg className="brand-mark" viewBox="0 0 32 32" width={size} height={size} aria-hidden>
      <rect width="32" height="32" rx="8" fill="var(--primary)" />
      <path d="M11.5 25V7.5h6a5.75 5.75 0 0 1 0 11.5h-6" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="17.4" cy="13.25" r="1.7" fill="#fff" />
    </svg>
  );
}

export function Brand({ to = "/" }: { to?: string }) {
  return (
    <Link to={to} className="brand" aria-label="Purser home">
      <Mark />
      Purser
    </Link>
  );
}

export function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  return [
    copied,
    (text: string) => {
      const done = () => {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1600);
      };
      if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text).then(done, done);
      else done();
    },
  ];
}

export function CopyButton({ value, label = "value", text = "Copy" }: { value: string; label?: string; text?: string }) {
  const [copied, copy] = useCopy();
  return (
    <button type="button" className="copy-btn" onClick={() => copy(value)} aria-label={`Copy ${label}`}>
      <Icon d={copied ? ICONS.check : ICONS.copy} size={14} />
      {copied ? "Copied" : text}
      <span className="visually-hidden" aria-live="polite">
        {copied ? `${label} copied` : ""}
      </span>
    </button>
  );
}

export const shorten = (value: string, head = 10, tail = 8) => (value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value);

export function Hash({ value, label, href, short, noCopy }: { value: string; label?: string; href?: string; short?: boolean; noCopy?: boolean }) {
  const shown = short ? shorten(value) : value;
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
      )}
      {!noCopy && <CopyButton value={value} label={label ?? "value"} />}
    </span>
  );
}

export type Tone = "ok" | "warn" | "bad" | "brand" | "info" | "neutral";

export function Pill({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  const cls = tone === "brand" ? "info" : tone === "neutral" ? "" : tone;
  return (
    <span className={`pill ${cls}`}>
      <span className="dot" aria-hidden />
      {children}
    </span>
  );
}

export function Tick({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 7.4l2.9 2.9 6.1-6.6" />
    </svg>
  );
}

export type StepState = "pending" | "active" | "done" | "failed";

export function Steps({ steps }: { steps: Array<{ title: string; detail?: ReactNode; state: StepState }> }) {
  return (
    <ol className="progress" aria-live="polite">
      {steps.map((s, i) => (
        <li key={i} className={s.state}>
          <span className="marker" aria-hidden>
            {s.state === "done" ? <Tick /> : s.state === "failed" ? "!" : s.state === "active" ? <span className="spinner" style={{ width: 12, height: 12 }} /> : i + 1}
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

/** Placeholder rows shaped like a list of activity rows. */
export function SkeletonList({ rows = 4 }: { rows?: number }) {
  return (
    <ul className="rows" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="row-item">
          <Skeleton width={34} height={34} />
          <div className="row-main">
            <Skeleton width={`${60 - i * 6}%`} height={16} />
            <Skeleton width={`${40 - i * 4}%`} height={12} />
          </div>
          <Skeleton width={70} height={16} />
        </li>
      ))}
    </ul>
  );
}

const NOTE_ICON = { ok: ICONS.check, bad: ICONS.alert, warn: ICONS.alert, brand: ICONS.info };

export function Note({ tone, children, role, icon = true }: { tone?: "ok" | "bad" | "warn" | "brand"; children: ReactNode; role?: "alert" | "status"; icon?: boolean }) {
  return (
    <div className={`note ${tone && tone !== "brand" ? tone : ""}`} role={role}>
      {icon && (
        <span className="note-icon">
          <Icon d={NOTE_ICON[tone ?? "brand"]} size={18} />
        </span>
      )}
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

/** A section that failed to load: what happened and a retry. */
export function LoadError({ title, error, onRetry }: { title: string; error?: unknown; onRetry?: () => void }) {
  return (
    <Empty icon={ICONS.alert} title={title}>
      {error !== undefined && <p>{error instanceof Error ? error.message.split("\n")[0] : String(error)}</p>}
      {onRetry && (
        <span className="row">
          <button className="btn secondary sm" onClick={onRetry}>
            <Icon d={ICONS.refresh} size={15} />
            Try again
          </button>
        </span>
      )}
    </Empty>
  );
}

/** Spent vs limit, as a bar. */
/**
 * Spent vs limit, as a bar (capped at 100%). `soft`: going over is not an
 * alarm here (e.g. the limit was changed during the day), so stay neutral.
 */
export function Meter({ label, value, max, valueText, foot, soft }: { label: string; value: bigint; max: bigint; valueText: string; foot?: ReactNode; soft?: boolean }) {
  const pct = max > 0n ? Math.min(100, Number((value * 10_000n) / max) / 100) : 0;
  const over = max > 0n && value > max;
  const tone = soft ? (over ? "over" : pct >= 80 ? "warn" : "") : pct >= 100 ? "bad" : pct >= 80 ? "warn" : "";
  return (
    <div className="meter">
      <div className="meter-top">
        <span className="label">{label}</span>
        <span className="value">{valueText}</span>
      </div>
      <div className="meter-track" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
        <div className={`meter-fill ${tone}`} style={{ width: `${pct}%` }} />
      </div>
      {foot && <div className="xs muted">{foot}</div>}
    </div>
  );
}

export function CodeBlock({ code, label }: { code: string; label?: string }) {
  const [copied, copy] = useCopy();
  return (
    <div className="code-block">
      <pre aria-label={label} tabIndex={0}>
        {code}
      </pre>
      <button type="button" className={`code-copy ${copied ? "done" : ""}`} onClick={() => copy(code)} aria-label={`Copy ${label ?? "code"}`}>
        <Icon d={copied ? ICONS.check : ICONS.copy} size={14} />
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
      <strong>The Purser contract is not deployed yet.</strong>
      <span>
        {what} See <Link to="/mcp">the install guide</Link> to get your agent ready meanwhile.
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

/** A small set of mutually exclusive options (filters, client tabs). */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}
