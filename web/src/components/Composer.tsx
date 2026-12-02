import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { waitForNativeTx } from "../lib/chain";
import { explorerTx, NETWORK } from "../lib/config";
import { errorText } from "../lib/format";
import { messageBytesLeft, messageMemo } from "../lib/messages";
import { assertAccount, signMemo, WalletError } from "../lib/qorex";
import { Icon, ICONS, Note } from "./Bits";

/**
 * Owner → agent message: a QoreX-signed 1 uqor transfer to yourself whose
 * memo carries the text. Every agent on the account reads it with
 * read_owner_messages after the chain (and the MCP server) verify it.
 */
export function Composer({ owner, readOnly, compact }: { owner: string; readOnly: boolean; compact?: boolean }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [state, setState] = useState<{ phase: "idle" | "wallet" | "including" | "done" | "failed"; error?: string; code?: string; txHash?: string }>({ phase: "idle" });
  const left = messageBytesLeft(text.trim());
  const busy = state.phase === "wallet" || state.phase === "including";
  const tooLong = left < 0;

  async function send() {
    const t = text.trim();
    if (!t || tooLong) return;
    setState({ phase: "wallet" });
    try {
      await assertAccount(owner);
      const { txHash } = await signMemo(owner, messageMemo(t));
      setState({ phase: "including", txHash });
      const tx = await waitForNativeTx(txHash, 60_000);
      if (tx.code !== 0) throw new Error(`QoreChain refused the message (code ${tx.code}).`);
      setState({ phase: "done", txHash });
      setText("");
      // The REST index can lag the RPC by a block or two.
      setTimeout(() => void qc.invalidateQueries({ queryKey: ["messages", owner] }), 2500);
      setTimeout(() => void qc.invalidateQueries({ queryKey: ["messages", owner] }), 8000);
    } catch (err) {
      setState({ phase: "failed", error: errorText(err), code: err instanceof WalletError ? err.code : undefined });
    }
  }

  if (readOnly) {
    return <p className="small muted">Connect QoreX as this account to send your agents signed instructions.</p>;
  }

  return (
    <form
      className="stack"
      style={{ gap: 10 }}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="field">
        <label htmlFor="message">Message to your agents</label>
        <textarea
          id="message"
          className="input"
          rows={compact ? 3 : 3}
          placeholder="Stop buying API credits until Monday."
          value={text}
          aria-invalid={tooLong}
          aria-describedby="message-count"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
          }}
          disabled={busy}
        />
        <span className={tooLong ? "error" : "hint"} id="message-count">
          {tooLong ? `${-left} bytes too long` : `${left} bytes left. QoreX signs it with your ML-DSA-87 key.`}
        </span>
      </div>
      <div className="row">
        <button className="btn" type="submit" disabled={busy || !text.trim() || tooLong}>
          {busy ? <span className="spinner" aria-hidden /> : <Icon d={ICONS.send} size={16} />}
          {state.phase === "wallet" ? "Waiting for QoreX…" : state.phase === "including" ? "Sending…" : "Sign and send"}
        </button>
      </div>
      {state.phase === "done" && state.txHash && (
        <Note tone="ok" role="status">
          <span>
            Sent and verified by the chain.{" "}
            <a href={explorerTx(state.txHash)} target="_blank" rel="noreferrer">
              View transaction
            </a>
          </span>
        </Note>
      )}
      {state.phase === "failed" && (
        <Note tone="bad" role="alert">
          <span>{state.error}</span>
          {state.code === "INSUFFICIENT_FUNDS" && (
            <a href={NETWORK.faucet} target="_blank" rel="noreferrer">
              Get free test QOR from the faucet
            </a>
          )}
        </Note>
      )}
    </form>
  );
}
