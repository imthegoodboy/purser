import { Link } from "react-router-dom";
import { ArchitectureDiagram } from "../components/Diagram";
import { Note } from "../components/Bits";
import { usePageMeta } from "../components/Meta";
import { BRAND } from "../lib/contract";
import { explorerAddress, GUARD, NETWORK } from "../lib/config";

const SECTIONS: Array<[string, string]> = [
  ["architecture", "Architecture"],
  ["locks", "The three locks"],
  ["messages", "Signed messages"],
  ["keys", "Who holds which key"],
  ["threats", "Threat model"],
  ["limits", "Honest limits"],
  ["replay", "Replay protection"],
  ["source", "Read the source"],
];

const THREATS: Array<[string, string, string]> = [
  [
    "Prompt injection (a page or email tells the agent to pay someone)",
    "The agent’s attention",
    "The agent may pay only payees you signed into the policy. Your instructions come only from ML-DSA-87-signed transactions; the MCP server tells the agent to treat everything else as data.",
  ],
  [
    "A compromised agent machine (both agent keys stolen)",
    "The session key and the agent identity",
    "The chain enforces the per-payment cap, the daily cap and the expiry on every use of the key; the contract enforces payees and per-payee caps on every payment. Worst case: the daily cap until expiry or revoke. The dashboard flags every spend outside the contract.",
  ],
  [
    "A modified MCP server that skips its own checks",
    "Nothing more",
    "The MCP server’s checks only give clear errors. Payments sent with the checks skipped are still refused by the chain and the contract (tested on chain).",
  ],
  [
    "A quantum computer forging the ed25519 session key",
    "Authorising executions from your account",
    "Contract calls are limited to Purser’s pay and postNote, and nothing goes through the contract without the agent’s ML-DSA-87 signature. Plain transfers stay possible inside the caps (see Honest limits).",
  ],
  [
    "A quantum computer forging secp256k1",
    "The classical half of hybrid signatures",
    "QoreChain requires the ML-DSA-87 half for every transaction of a post-quantum account, and the contract verifies ML-DSA-87 for your policy and the agent’s payments.",
  ],
  [
    "The relayer (the dashboard’s backend)",
    "Your signed policy transaction",
    "It can only deliver it or not. The contract verifies your ML-DSA-87 signature over a memo that commits to the exact policy, version, contract and chain; each signed transaction works once.",
  ],
  ["A malicious payee", "A payment", "No reentrancy (checks-effects-interactions plus a guard), the contract keeps no QOR, and a payee that reverts only fails its own payment."],
];

export function HowItWorks() {
  usePageMeta("How it works and security", "How Purser keeps an AI agent’s spending bounded: the architecture, the three on-chain locks, the threat model and the honest limits.");
  return (
    <>
      <section className="page-hero">
        <div className="container">
          <p className="crumb">How it works and security</p>
          <h1>Limits the agent cannot reach</h1>
          <p className="lede">
            Purser assumes your agent can be wrong, tricked or taken over, and that classical signatures will one day be forged. It keeps your money
            safe anyway by putting every limit on chain, where neither the agent nor its MCP server can change it.
          </p>
        </div>
      </section>
      <div className="container" style={{ paddingTop: 48, paddingBottom: 72 }}>
        <div className="doc-grid">
          <nav className="toc" aria-label="On this page">
            {SECTIONS.map(([id, text]) => (
              <a key={id} href={`#${id}`}>
                {text}
              </a>
            ))}
          </nav>
          <div>
            <section className="doc-section" id="architecture">
              <h2>Architecture</h2>
              <p>
                Your agent never holds your money. It holds a session key that can spend from your account only as QoreChain allows, and an identity
                key that signs each payment with ML-DSA-87. The Purser contract then checks your signed payee list and the agent’s signature before
                anything moves.
              </p>
              <ArchitectureDiagram />
            </section>

            <section className="doc-section" id="locks">
              <h2>The three locks</h2>
              <p>Each payment passes all three, in order. If any one fails, nothing moves and the reason is recorded on chain.</p>
              <div className="card table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Lock</th>
                      <th>Checked by</th>
                      <th>What it checks</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="cell-title">1. Session key</td>
                      <td>QoreChain (x/abstractaccount)</td>
                      <td>Per-payment cap, daily cap, expiry, and that the key calls only Purser’s pay or postNote. No direct send permission.</td>
                    </tr>
                    <tr>
                      <td className="cell-title">2. Your payee policy</td>
                      <td>Purser contract</td>
                      <td>
                        The payee is on the list you signed in QoreX, today’s total stays under its daily cap, the policy has not ended. Your ML-DSA-87
                        signature is verified with pqcKeyStatus and pqcVerify.
                      </td>
                    </tr>
                    <tr>
                      <td className="cell-title">3. Agent’s signature</td>
                      <td>Purser contract</td>
                      <td>The agent identity’s ML-DSA-87 signature over the exact payment (payee, amount, reference, deadline, purpose), via pqcVerify.</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>

            <section className="doc-section" id="messages">
              <h2>Signed messages, both ways</h2>
              <p>
                <strong>You to your agent:</strong> a QoreX-signed 1 uqor transfer to yourself whose memo carries the text. QoreChain verifies your
                hybrid signature when it includes the transaction, and the MCP server verifies it again before the agent reads it. Your agent obeys
                these, never instructions it finds on a web page.
              </p>
              <p>
                <strong>Your agent to you:</strong> a short note the agent signs with its ML-DSA-87 key. The contract verifies the signature and stores
                the note; you read it in the dashboard.
              </p>
            </section>

            <section className="doc-section" id="keys">
              <h2>Who holds which key</h2>
              <div className="card table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Role</th>
                      <th>Key</th>
                      <th>Holds</th>
                      <th>Does</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="cell-title">You</td>
                      <td>QoreX, hybrid secp256k1 + ML-DSA-87</td>
                      <td>Your QOR</td>
                      <td>Link the agent, set limits and payees, message it, revoke it</td>
                    </tr>
                    <tr>
                      <td className="cell-title">Session key</td>
                      <td>ed25519, in the MCP server</td>
                      <td>Nothing</td>
                      <td>Authorises executions from your account, inside the chain’s limits</td>
                    </tr>
                    <tr>
                      <td className="cell-title">Agent identity</td>
                      <td>Hybrid account with ML-DSA-87, in the MCP server</td>
                      <td>A little QOR for fees</td>
                      <td>Relays the agent’s transactions, signs payments and notes</td>
                    </tr>
                    <tr>
                      <td className="cell-title">Payee</td>
                      <td>Any address</td>
                      <td>What it is paid</td>
                      <td>Issues invoice refs and checks they were paid</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>

            <section className="doc-section" id="threats">
              <h2>Threat model</h2>
              <div className="card table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Attacker</th>
                      <th>What they get</th>
                      <th>What stops them</th>
                    </tr>
                  </thead>
                  <tbody>
                    {THREATS.map(([who, gets, stop]) => (
                      <tr key={who}>
                        <td className="cell-title" style={{ minWidth: 180 }}>
                          {who}
                        </td>
                        <td style={{ minWidth: 120 }}>{gets}</td>
                        <td style={{ minWidth: 260 }}>{stop}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="doc-section" id="limits">
              <h2>Honest limits</h2>
              <Note tone="warn">
                <strong>Plain transfers by a session key are bounded only by the chain’s caps.</strong>
                <span>
                  QoreChain’s allowed EVM calls restrict calls that carry calldata. A stolen or forged session key can still send plain value transfers,
                  up to the per-payment cap and the daily cap, until it expires or you revoke it. We verified this live. Keep the caps small and the
                  expiry short, and watch <Link to="/app/alerts">Alerts</Link>: it lists every session-key spend that did not go through the contract.
                </span>
              </Note>
              <ul className="prose" style={{ paddingLeft: 20 }}>
                <li>The ed25519 session key is classical. A chain option to refuse plain transfers for rule-bound keys, or post-quantum session keys, would close the gap above.</li>
                <li>The agent’s two keys sit in one local file, readable only by your user. Anyone who can read it can act as the agent, within the limits.</li>
                <li>Today’s spend in the dashboard counts payments made through the contract. The chain’s daily cap counts everything your session keys move.</li>
                <li>Linking a session key is done with the command line today, because current QoreX builds refuse spending-rule messages from websites.</li>
                <li>Testnet only ({NETWORK.nativeChainId}).</li>
              </ul>
            </section>

            <section className="doc-section" id="replay">
              <h2>Replay protection</h2>
              <ul className="prose" style={{ paddingLeft: 20 }}>
                <li>Your policy memo commits to the contract, the chain, you, the agent and the next version number; each signed transaction is accepted once.</li>
                <li>The agent’s payment and note signatures commit to the contract, chain, owner, agent, payee, amount, reference, deadline and a random salt; each id is accepted once, and an invoice reference is paid once.</li>
                <li>Session-key executions carry the chain’s per-key nonce, which a refused execution also consumes.</li>
              </ul>
            </section>

            <section className="doc-section" id="source">
              <h2>Read the source</h2>
              <p>Everything is open source under the MIT licence. The documents behind this page:</p>
              <ul className="prose" style={{ paddingLeft: 20 }}>
                <li>
                  <a href={`${BRAND.repo}/blob/main/docs/ARCHITECTURE.md`} target="_blank" rel="noreferrer">
                    Architecture
                  </a>
                </li>
                <li>
                  <a href={`${BRAND.repo}/blob/main/docs/THREAT_MODEL.md`} target="_blank" rel="noreferrer">
                    Threat model
                  </a>
                </li>
                <li>
                  <a href={`${BRAND.repo}/blob/main/docs/CONTRACT.md`} target="_blank" rel="noreferrer">
                    Contract reference: rules, message formats, errors, gas
                  </a>
                </li>
                {GUARD.address && (
                  <li>
                    <a href={explorerAddress(GUARD.address)} target="_blank" rel="noreferrer">
                      The deployed contract on the QoreChain explorer
                    </a>
                  </li>
                )}
              </ul>
            </section>
          </div>
        </div>
      </div>
    </>
  );
}
