import { useState } from "react";
import { Link } from "react-router-dom";
import { isHex, type Address, type Hex } from "viem";
import { PageHeader, SectionCard } from "../../components/AppBits";
import { CodeBlock, Hash, Icon, ICONS, Note, NotDeployed } from "../../components/Bits";
import { usePageMeta } from "../../components/Meta";
import { useNow } from "../../components/Motion";
import { evmToQor, parseParty } from "../../lib/address";
import { explorerAddress, GUARD, NETWORK } from "../../lib/config";
import { errorText, formatCountdown, formatWei } from "../../lib/format";
import { paymentForRef, REF_PER_PAYER } from "../../lib/guard";

const ZERO = `0x${"0".repeat(64)}`;

interface Invoice {
  payee?: string;
  amountWei?: string;
  amountUqor?: string;
  ref?: string;
  expires?: number;
  purpose?: string;
  contract?: string;
  error?: string;
  message?: string;
  [k: string]: unknown;
}

export function Merchants() {
  usePageMeta("Accept payments from AI agents", "Charge AI agents for your API with HTTP 402 and Purser: issue an invoice ref, let the agent pay on chain, check the payment before you serve.");
  const [check, setCheck] = useState<{ payee: string; ref: string }>({ payee: "", ref: "" });
  return (
    <>
      <PageHeader
        title="Accept payments from AI agents"
        description="Charge agents for your API or data with HTTP 402. The agent pays through Purser with your invoice ref; you check the payment on chain before you answer. No accounts, no API keys, no webhooks."
      />
      <div className="stack-lg">
        <NotDeployed what="Payments and invoice refs are recorded by it." />
        <ol className="flow-steps" style={{ padding: 0 }}>
          <li>
            <span className="n">Step 1</span>
            <h3>The agent asks for your resource</h3>
            <p>A normal HTTP request, for example GET /forecast?city=Lisbon.</p>
          </li>
          <li>
            <span className="n">Step 2</span>
            <h3>You answer 402 with an invoice</h3>
            <p>Payee, amount, an expiry and a ref only you can mint (an HMAC of the request works).</p>
          </li>
          <li>
            <span className="n">Step 3</span>
            <h3>The agent pays through Purser</h3>
            <p>Its fetch_paid tool pays with your ref, within its owner’s limits. The contract records the ref as paid.</p>
          </li>
          <li>
            <span className="n">Step 4</span>
            <h3>You check and serve</h3>
            <p>The agent repeats the request with the ref. You read paymentForRef from the contract and answer 200.</p>
          </li>
        </ol>

        <div className="grid-2" style={{ alignItems: "start" }}>
          <LiveInvoice onCheck={(payee, ref) => setCheck({ payee, ref })} />
          <PaymentCheck key={`${check.payee}${check.ref}`} initialPayee={check.payee} initialRef={check.ref} />
        </div>

        <SectionCard title="Check a payment from your server" sub="One read from the contract; no gas, no key">
          <div className="card-body stack">
            <CodeBlock
              label="Server check with viem"
              code={`import { createPublicClient, http } from "viem";

const client = createPublicClient({ transport: http("${NETWORK.evmRpc}") });

// After the agent retries with ?ref=…
const [intentId, amount${REF_PER_PAYER ? "" : ", payer"}] = await client.readContract({
  address: "${GUARD.address ?? "0x…"}",
  abi: purserAbi,
  functionName: "paymentForRef",
  args: [yourPayeeAddress, ${REF_PER_PAYER ? "payerAddress, " : ""}ref],
});
const paid = intentId !== "0x${"0".repeat(64)}" && amount >= priceWei;`}
            />
            <p className="small muted">
              The demo API in this app works exactly like this: <code>/api/demo/forecast</code> answers 402 with an invoice and returns the real 3-day forecast
              once the ref is paid. The <Link to="/mcp">MCP server’s</Link> fetch_paid tool handles the whole flow for the agent.
            </p>
          </div>
        </SectionCard>
      </div>
    </>
  );
}

function LiveInvoice({ onCheck }: { onCheck: (payee: string, ref: string) => void }) {
  const now = useNow(1000);
  const [city, setCity] = useState("Lisbon");
  const [state, setState] = useState<{ status: "idle" | "loading" | "done" | "error"; http?: number; body?: Invoice; error?: string }>({ status: "idle" });

  async function load() {
    if (!city.trim()) return;
    setState({ status: "loading" });
    try {
      const res = await fetch(`/api/demo/forecast?city=${encodeURIComponent(city.trim())}`, { headers: { accept: "application/json" } });
      const body = (await res.json().catch(() => ({}))) as Invoice;
      setState({ status: "done", http: res.status, body });
    } catch (err) {
      setState({ status: "error", error: errorText(err) });
    }
  }

  const inv = state.body;
  const left = inv?.expires ? inv.expires - Math.floor(now / 1000) : undefined;
  return (
    <SectionCard title="Try the demo API" sub="A real paid endpoint, answering from this app’s server">
      <div className="card-body stack">
        <form
          className="field"
          onSubmit={(e) => {
            e.preventDefault();
            void load();
          }}
        >
          <label htmlFor="city">City</label>
          <div className="input-row">
            <input id="city" className="input" value={city} maxLength={64} onChange={(e) => setCity(e.target.value)} autoComplete="off" />
            <button className="btn" type="submit" disabled={state.status === "loading" || !city.trim()}>
              {state.status === "loading" && <span className="spinner" aria-hidden />}
              Request forecast
            </button>
          </div>
          <span className="hint">
            GET <span className="mono">/api/demo/forecast?city={encodeURIComponent(city.trim() || "…")}</span>
          </span>
        </form>
        {state.status === "error" && <Note tone="bad">{state.error}</Note>}
        {state.status === "done" && inv && (
          <div className="stack" aria-live="polite">
            <div className="row">
              <span className={`http-status ${state.http === 200 ? "ok" : ""}`}>HTTP {state.http}</span>
              <span className="small muted">{state.http === 402 ? "Payment required: here is the invoice" : inv.message ?? ""}</span>
            </div>
            {state.http === 402 && inv.payee && inv.ref ? (
              <>
                <dl className="kv">
                  <dt>Pay</dt>
                  <dd className="strong">{inv.amountWei ? formatWei(BigInt(inv.amountWei)) : "?"}</dd>
                  <dt>To</dt>
                  <dd>
                    <Hash value={inv.payee} href={explorerAddress(inv.payee)} short />
                  </dd>
                  <dt>Invoice ref</dt>
                  <dd>
                    <Hash value={inv.ref} short />
                  </dd>
                  <dt>For</dt>
                  <dd>{inv.purpose}</dd>
                  <dt>Expires</dt>
                  <dd className="num">{left !== undefined ? (left > 0 ? `in ${formatCountdown(left)}` : "expired") : "?"}</dd>
                </dl>
                <span>
                  <button className="btn secondary sm" onClick={() => onCheck(inv.payee!, inv.ref!)}>
                    <Icon d={ICONS.search} size={15} />
                    Check if this invoice is paid
                  </button>
                </span>
              </>
            ) : null}
            <details>
              <summary className="small strong" style={{ cursor: "pointer", color: "var(--link)" }}>
                Raw response
              </summary>
              <div style={{ marginTop: 8 }}>
                <CodeBlock code={JSON.stringify(inv, null, 2)} label="Response body" />
              </div>
            </details>
          </div>
        )}
      </div>
    </SectionCard>
  );
}

function PaymentCheck({ initialPayee, initialRef }: { initialPayee: string; initialRef: string }) {
  const [payee, setPayee] = useState(initialPayee);
  const [payer, setPayer] = useState("");
  const [ref, setRef] = useState(initialRef);
  const [touched, setTouched] = useState(false);
  const [state, setState] = useState<{ status: "idle" | "loading" | "done" | "error"; result?: { intentId: Hex; amount: bigint; owner?: Address }; error?: string }>({ status: "idle" });

  const payeeP = parseParty(payee);
  const payerP = payer.trim() ? parseParty(payer) : undefined;
  const refOk = isHex(ref.trim()) && ref.trim().length === 66;
  const errors = {
    payee: !payeeP ? "A 0x or qor1 address." : undefined,
    payer: REF_PER_PAYER && !payerP ? "Enter the paying account (0x or qor1)." : payer.trim() && !payerP ? "A 0x or qor1 address." : undefined,
    ref: !refOk ? "The 32-byte ref from the invoice (0x + 64 hex)." : undefined,
  };
  const ok = !errors.payee && !errors.payer && !errors.ref;

  async function run() {
    setTouched(true);
    if (!ok || !GUARD.address) return;
    setState({ status: "loading" });
    try {
      const result = await paymentForRef(payeeP!.evm, ref.trim() as Hex, payerP?.evm);
      setState({ status: "done", result });
    } catch (err) {
      setState({ status: "error", error: errorText(err) });
    }
  }

  const r = state.result;
  const paid = r && r.intentId.toLowerCase() !== ZERO;
  return (
    <SectionCard title="Check a payment" sub="Reads paymentForRef from the contract">
      <form
        className="card-body stack"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <div className="field">
          <label htmlFor="chk-payee">Payee (you)</label>
          <input id="chk-payee" className="input mono" placeholder="0x… or qor1…" value={payee} spellCheck={false} onChange={(e) => setPayee(e.target.value)} aria-invalid={touched && !!errors.payee} />
          {touched && errors.payee && <span className="error">{errors.payee}</span>}
        </div>
        <div className="field">
          <label htmlFor="chk-payer">Payer account{REF_PER_PAYER ? "" : " (optional)"}</label>
          <input id="chk-payer" className="input mono" placeholder="qor1… of the agent’s owner" value={payer} spellCheck={false} onChange={(e) => setPayer(e.target.value)} aria-invalid={touched && !!errors.payer} />
          {touched && errors.payer ? (
            <span className="error">{errors.payer}</span>
          ) : (
            <span className="hint">{REF_PER_PAYER ? "Refs are recorded per payer." : "The current contract returns the payer itself."}</span>
          )}
        </div>
        <div className="field">
          <label htmlFor="chk-ref">Invoice ref</label>
          <input id="chk-ref" className="input mono" placeholder="0x…" value={ref} spellCheck={false} onChange={(e) => setRef(e.target.value)} aria-invalid={touched && !!errors.ref} />
          {touched && errors.ref && <span className="error">{errors.ref}</span>}
        </div>
        <span>
          <button className="btn" type="submit" disabled={state.status === "loading" || !GUARD.address}>
            {state.status === "loading" && <span className="spinner" aria-hidden />}
            Check payment
          </button>
        </span>
        {state.status === "error" && <Note tone="bad">{state.error}</Note>}
        {state.status === "done" &&
          r &&
          (paid ? (
            <Note tone="ok" role="status">
              <strong>Paid: {formatWei(r.amount)}</strong>
              <span>
                {r.owner && r.owner !== "0x0000000000000000000000000000000000000000" && <>From {evmToQor(r.owner).slice(0, 14)}…. </>}
                Payment id {r.intentId.slice(0, 14)}…. <Link to={`/app/verify?q=${r.intentId}`}>Verify its signature</Link>
              </span>
            </Note>
          ) : (
            <Note tone="warn" role="status">
              <strong>Not paid</strong>
              <span>No Purser payment is recorded for this ref{REF_PER_PAYER ? " from this payer" : ""} yet. Answer 402 again.</span>
            </Note>
          ))}
      </form>
    </SectionCard>
  );
}
