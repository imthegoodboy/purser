import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { QOREX_DOWNLOAD_URLS } from "@qorechain/qorex-types";
import { shortAddress } from "../lib/address";
import { connectQorex, currentAccount, waitForQorex, WalletError, type WalletAccount } from "../lib/qorex";

type WalletState =
  | { status: "detecting" }
  | { status: "absent" }
  | { status: "disconnected"; error?: string }
  | { status: "connecting" }
  | { status: "connected"; account: WalletAccount };

interface WalletApi {
  state: WalletState;
  account?: WalletAccount;
  connect(): Promise<void>;
  disconnect(): void;
  /** Re-read the active QoreX account (it emits no change events). */
  refresh(): Promise<WalletAccount | undefined>;
}

const WalletContext = createContext<WalletApi | null>(null);
const REMEMBER = "qoreguard.wallet.connected";
/** QoreX emits no account-change events: re-read on focus, at most this often. */
const FOCUS_REFRESH_MS = 60_000;

const remembered = () => {
  try {
    return localStorage.getItem(REMEMBER) === "1";
  } catch {
    return false;
  }
};
const remember = (on: boolean) => {
  try {
    if (on) localStorage.setItem(REMEMBER, "1");
    else localStorage.removeItem(REMEMBER);
  } catch {
    // storage unavailable: the user just reconnects next time
  }
};

export function WalletProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<WalletState>({ status: "detecting" });
  const lastRefresh = useRef(0);

  useEffect(() => {
    let live = true;
    (async () => {
      const present = await waitForQorex();
      if (!live) return;
      if (!present) return setState({ status: "absent" });
      if (!remembered()) return setState({ status: "disconnected" });
      try {
        const account = await currentAccount();
        lastRefresh.current = Date.now();
        if (live) setState({ status: "connected", account });
      } catch {
        if (live) setState({ status: "disconnected" });
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const account = await currentAccount();
      lastRefresh.current = Date.now();
      setState((s) => (s.status === "connected" && s.account.address === account.address ? s : { status: "connected", account }));
      return account;
    } catch {
      return undefined;
    }
  }, []);

  useEffect(() => {
    if (state.status !== "connected") return;
    const onFocus = () => {
      if (document.visibilityState === "visible" && Date.now() - lastRefresh.current > FOCUS_REFRESH_MS) void refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [state.status, refresh]);

  const connect = useCallback(async () => {
    setState({ status: "connecting" });
    try {
      const account = await connectQorex();
      remember(true);
      lastRefresh.current = Date.now();
      setState({ status: "connected", account });
    } catch (err) {
      const e = err instanceof WalletError ? err : undefined;
      if (e?.code === "NOT_INSTALLED") return setState({ status: "absent" });
      setState({ status: "disconnected", error: e?.message ?? "QoreX did not connect." });
    }
  }, []);

  const disconnect = useCallback(() => {
    remember(false);
    setState({ status: "disconnected" });
  }, []);

  const api = useMemo<WalletApi>(
    () => ({ state, account: state.status === "connected" ? state.account : undefined, connect, disconnect, refresh }),
    [state, connect, disconnect, refresh],
  );
  return <WalletContext.Provider value={api}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletApi {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet outside WalletProvider");
  return ctx;
}

export function WalletButton() {
  const { state, connect, disconnect } = useWallet();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (menu.current && !menu.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  switch (state.status) {
    case "detecting":
      return (
        <span className="wallet-link" aria-live="polite">
          <span className="dot" /> <span className="faint">QoreX</span>
        </span>
      );
    case "absent":
      return (
        <a className="wallet-link off" href={QOREX_DOWNLOAD_URLS.chrome} target="_blank" rel="noreferrer">
          <span className="dot" /> Get QoreX
        </a>
      );
    case "connecting":
      return (
        <span className="wallet-link" aria-live="polite">
          <span className="spinner" style={{ width: 12, height: 12 }} /> Connecting
        </span>
      );
    case "disconnected":
      return (
        <button className="wallet-link off" onClick={() => void connect()} title={state.error}>
          <span className="dot" /> Connect QoreX
        </button>
      );
    case "connected":
      return (
        <div style={{ position: "relative" }} ref={menu}>
          <button className="wallet-link on" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <span className="dot" />
            <span className="hash" style={{ color: "var(--text)", fontSize: "0.85rem" }}>
              {shortAddress(state.account.address, 7, 4)}
            </span>
          </button>
          {open && (
            <div className="wallet-menu" role="dialog" aria-label="Wallet">
              <span className="small muted">Connected with QoreX on QoreChain testnet</span>
              <span className="hash">{state.account.address}</span>
              <span className="row">
                <button
                  className="link-btn"
                  onClick={() =>
                    void navigator.clipboard?.writeText(state.account.address).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1400);
                    })
                  }
                >
                  {copied ? "Copied" : "Copy address"}
                </button>
                <button
                  className="link-btn"
                  onClick={() => {
                    setOpen(false);
                    disconnect();
                  }}
                >
                  Disconnect
                </button>
              </span>
            </div>
          )}
        </div>
      );
  }
}

/** Inline prompt used inside pages that need a wallet. */
export function ConnectPrompt({ reason }: { reason: string }) {
  const { state, connect } = useWallet();
  if (state.status === "absent") {
    return (
      <div className="note warn">
        <div className="note-body">
          <strong>QoreX is not installed in this browser.</strong>
          <span>{reason}</span>
          <span className="row">
            <a href={QOREX_DOWNLOAD_URLS.chrome} target="_blank" rel="noreferrer">
              Chrome, Brave or Edge
            </a>
            <a href={QOREX_DOWNLOAD_URLS.firefox} target="_blank" rel="noreferrer">
              Firefox
            </a>
          </span>
          <span className="xs">On a phone, open this page inside the QoreX app’s browser.</span>
        </div>
      </div>
    );
  }
  return (
    <div className="stack" style={{ gap: 12 }}>
      <p className="muted">{reason}</p>
      <span>
        <button className="btn" onClick={() => void connect()} disabled={state.status === "connecting" || state.status === "detecting"}>
          {state.status === "connecting" ? "Connecting…" : "Connect QoreX"}
        </button>
      </span>
      {state.status === "disconnected" && state.error && (
        <div className="note bad" role="alert">
          <div className="note-body">{state.error}</div>
        </div>
      )}
    </div>
  );
}
