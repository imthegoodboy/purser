import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { isQorAddress, qorToEvm, shortAddress } from "../lib/address";
import { nativeBalance, pqcKeyStatus } from "../lib/chain";
import { NETWORK } from "../lib/config";
import { ConnectPrompt, useWallet } from "./Wallet";

export interface Owner {
  address: string;
  evm: Address;
}

/**
 * Whose console this is: the connected QoreX account, or any account given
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

export function useOwnerBasics(owner?: Owner) {
  const balance = useQuery({ queryKey: ["balance", owner?.address], queryFn: () => nativeBalance(owner!.address), enabled: !!owner, refetchInterval: 20_000 });
  const pqc = useQuery({ queryKey: ["pqc", owner?.evm], queryFn: () => pqcKeyStatus(owner!.evm), enabled: !!owner, staleTime: 60_000 });
  return { balance, pqc };
}

export function ReadOnlyBanner({ owner, connected }: { owner: Owner; connected?: Owner }) {
  return (
    <div className="note brand" role="status">
      <div className="note-body">
        <strong>Read-only view of {shortAddress(owner.address, 12, 6)}</strong>
        <span>
          Everything here is public chain data.{" "}
          {connected ? `QoreX is connected as ${shortAddress(connected.address, 10, 4)}, a different account, so nothing can be changed here.` : "Connect QoreX as this account to make changes."}
        </span>
      </div>
    </div>
  );
}

/** Shown when no account is connected: connect, or look at any account read-only. */
export function OwnerGate({ reason }: { reason: string }) {
  const navigate = useNavigate();
  const [addr, setAddr] = useState("");
  const [touched, setTouched] = useState(false);
  const valid = isQorAddress(addr.trim().toLowerCase());
  return (
    <div className="split">
      <div className="card stack">
        <h2 className="card-title">Connect your wallet</h2>
        <ConnectPrompt reason={reason} />
        <p className="xs faint">
          QoreGuard works on QoreChain testnet ({NETWORK.nativeChainId}). Nothing about you leaves this browser except calls to QoreChain and,
          when you save a policy, to the QoreGuard relayer.
        </p>
      </div>
      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (valid) navigate(`/app?address=${addr.trim().toLowerCase()}`);
        }}
      >
        <h2 className="card-title">Or look at an account read-only</h2>
        <p className="small muted">See any owner’s agents, limits and activity, straight from the chain. No wallet needed.</p>
        <div className="field">
          <label htmlFor="view-address">Owner address</label>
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
        </div>
      </form>
    </div>
  );
}
