import { useState, type ReactNode } from "react";
import { keyBytes } from "../lib/agents";
import { waitForNativeTx } from "../lib/chain";
import { explorerTx } from "../lib/config";
import { errorText } from "../lib/format";
import { assertAccount, encodeMessages, loadSdk, signAndBroadcast, WalletError } from "../lib/qorex";
import { CodeBlock, ConfirmDialog, Icon, ICONS, Note } from "./Bits";

/** What to run instead when QoreX cannot sign an x/abstractaccount message. */
export function CliFallback({ command, children }: { command: string; children?: ReactNode }) {
  return (
    <div className="stack-sm">
      <span className="small">
        {children ?? "You can do the same from the QoreGuard command line, on the machine where your agent runs:"}
      </span>
      <CodeBlock code={command} label="Command" />
      <span className="xs faint">
        The owner commands sign with <code>QOREGUARD_OWNER_MNEMONIC</code> (testnet demo owners). See the <a href="/mcp">install guide</a>.
      </span>
    </div>
  );
}

const fallbackWorthy = (err: unknown) =>
  err instanceof WalletError ? ["UNSUPPORTED_MESSAGE", "OUTDATED", "UNKNOWN", "TX_FAILED"].includes(err.code) : true;

/**
 * The kill switch: revoke an agent's session key in one owner-signed
 * transaction (MsgRevokeAuthenticator). The chain refuses the key at once.
 */
export function RevokeButton({
  owner,
  keyHex,
  name,
  onDone,
  disabled,
}: {
  owner: string;
  keyHex: string;
  name: string;
  onDone: (txHash: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; fallback: boolean }>();
  const [done, setDone] = useState<string>();

  async function revoke() {
    setBusy(true);
    setError(undefined);
    try {
      await assertAccount(owner);
      const { revokeAuthenticatorMsg } = await loadSdk();
      const msgs = await encodeMessages([revokeAuthenticatorMsg({ owner, scheme: "ed25519", pubkey: keyBytes(keyHex) })]);
      const { txHash } = await signAndBroadcast(msgs, "qoreguard: revoke agent", 300_000);
      const tx = await waitForNativeTx(txHash, 60_000);
      if (tx.code !== 0) throw new WalletError("TX_FAILED", `QoreChain refused the revocation (code ${tx.code}): ${tx.log}`);
      setDone(txHash);
      setOpen(false);
      onDone(txHash);
    } catch (err) {
      setError({ text: errorText(err), fallback: fallbackWorthy(err) && !(err instanceof WalletError && err.code === "REJECTED") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button className="btn danger-outline small" onClick={() => setOpen(true)} disabled={disabled}>
        <Icon d={ICONS.power} size={16} />
        Revoke
      </button>
      {done && (
        <span className="small" role="status" style={{ color: "var(--ok)", alignSelf: "center" }}>
          Revoked.{" "}
          <a href={explorerTx(done)} target="_blank" rel="noreferrer">
            View transaction
          </a>
        </span>
      )}
      {open && (
        <ConfirmDialog
          title={`Revoke ${name}?`}
          confirmLabel={busy ? "Waiting for QoreX…" : "Revoke in QoreX"}
          busy={busy}
          onConfirm={() => void revoke()}
          onClose={() => {
            setOpen(false);
            setError(undefined);
          }}
        >
          <p className="small muted">
            QoreChain stops accepting this agent’s session key as soon as the transaction is included: it can no longer pay or post notes
            from your account. Its payee policy stays on the contract but cannot be used without a key. To use the agent again, link a new
            key.
          </p>
          <p className="xs faint hash">Session key ed25519 {keyHex}</p>
          {error && (
            <Note tone="bad" role="alert">
              <span>{error.text}</span>
              {error.fallback && <CliFallback command="qoreguard owner revoke" />}
            </Note>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}
