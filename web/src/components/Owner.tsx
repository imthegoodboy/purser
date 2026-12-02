import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { isQorAddress, qorToEvm, shortAddress } from "../lib/address";
import { nativeBalance, pqcKeyStatus } from "../lib/chain";
import { NETWORK } from "../lib/config";
import { Icon, ICONS } from "./Bits";
import { ConnectPrompt, useWallet } from "./Wallet";

export interface Owner {
  address: string;
  evm: Address;
}

/** A testnet account with real agents, payments, notes and messages, for a read-only tour. */
export const DEMO_OWNER = "qor1h5d6nx4gkqjg99mmsw7urlgq02aec3552x5894";
export const demoHref = (path = "/app") => `${path}?address=${DEMO_OWNER}`;

/**
 * Whose dashboard this is: the connected QoreX account, or any account given
 * as ?address=qor1… (read-only: everything shown is public chain data).
 */
export function useOwner(): { owner?: Owner; readOnly: boolean; viewParam?: string; connected?: Owner } {
  const { account } = useWallet();
  const [params] = useSearchParams();
  const view = params.get("address")?.trim().toLowerCase();
  if (view && isQorAddress(view)) {
    const readOnly = account?.address !== view;
    return { owner: { address: view, evm: qorToEvm(view) }, readOnly, viewParam: view, connected: account };
  }
  return { owner: account, readOnly: false, connected: account };
}

/** Build app links that keep a read-only ?address= view across pages. */
export function useAppHref(): (path: string) => string {
  const { viewParam } = useOwner();
  return (path: string) => {
    if (!viewParam) return path;
    const [base, hash] = path.split("#");
    const sep = base.includes("?") ? "&" : "?";
    return `${base}${sep}address=${viewParam}${hash ? `#${hash}` : ""}`;
  };
}

export function useOwnerBasics(owner?: Owner) {
  const balance = useQuery({ queryKey: ["balance", owner?.address], queryFn: () => nativeBalance(owner!.address), enabled: !!owner, refetchInterval: 20_000 });
  const pqc = useQuery({ queryKey: ["pqc", owner?.evm], queryFn: () => pqcKeyStatus(owner!.evm), enabled: !!owner, staleTime: 60_000 });
  return { balance, pqc };
}

export function ReadOnlyBanner({ owner, connected }: { owner: Owner; connected?: Owner }) {
  const demo = owner.address === DEMO_OWNER;
  return (
    <div className="note" role="status">
      <span className="note-icon">
        <Icon d={ICONS.eye} size={18} />
      </span>
      <div className="note-body">
        <strong>{demo ? "You are looking at the live demo account" : `Read-only view of ${shortAddress(owner.address, 12, 6)}`}</strong>
        <span>
          {demo ? "A QoreChain testnet account with real agents, payments, notes and messages. " : "Everything here is public chain data. "}
          {connected
            ? `QoreX is connected as ${shortAddress(connected.address, 10, 4)}, a different account, so nothing can be changed here.`
            : "Connect QoreX as this account to make changes."}{" "}
          <Link to="/app">{connected ? "Back to your account" : "Leave this view"}</Link>
        </span>
      </div>
    </div>
  );
}

/** Shown when no account is connected: connect, try the demo account, or look up any account read-only. */
export function OwnerGate({ reason, title = "Connect your wallet" }: { reason: string; title?: string }) {
  const navigate = useNavigate();
  const [addr, setAddr] = useState("");
  const [touched, setTouched] = useState(false);
  const valid = isQorAddress(addr.trim().toLowerCase());
  return (
    <div className="grid-2">
      <section className="card card-pad stack">
        <span className="empty-icon" style={{ margin: 0 }}>
          <Icon d={ICONS.shieldCheck} />
        </span>
        <h2 className="card-title" style={{ fontSize: "1.15rem" }}>
          {title}
        </h2>
        <ConnectPrompt reason={reason} />
        <p className="xs muted">
          QoreGuard works on QoreChain testnet ({NETWORK.nativeChainId}). Nothing about you leaves this browser except calls to QoreChain and, when you
          save a policy, to the QoreGuard relayer.
        </p>
      </section>
      <section className="card card-pad stack">
        <span className="empty-icon" style={{ margin: 0 }}>
          <Icon d={ICONS.eye} />
        </span>
        <h2 className="card-title" style={{ fontSize: "1.15rem" }}>
          Look around first
        </h2>
        <p className="muted">Open a real testnet account with linked agents, payments, notes and messages. No wallet needed.</p>
        <span>
          <Link className="btn secondary" to={demoHref()}>
            <Icon d={ICONS.eye} size={16} />
            View a live demo account
          </Link>
        </span>
        <form
          className="field"
          style={{ marginTop: 4 }}
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            if (valid) navigate(`/app?address=${addr.trim().toLowerCase()}`);
          }}
        >
          <label htmlFor="view-address">Or look up any owner address</label>
          <div className="input-row">
            <input
              id="view-address"
              className="input mono"
              placeholder="qor1…"
              value={addr}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={touched && !valid}
              aria-describedby="view-address-error"
              onChange={(e) => setAddr(e.target.value)}
            />
            <button className="btn secondary" type="submit">
              View
            </button>
          </div>
          {touched && !valid && (
            <span className="error" id="view-address-error">
              Enter a qor1… address.
            </span>
          )}
        </form>
      </section>
    </div>
  );
}
