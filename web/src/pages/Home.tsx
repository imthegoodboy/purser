import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { CodeBlock, Icon, ICONS, Skeleton } from "../components/Bits";
import { usePageMeta } from "../components/Meta";
import { DEMO_OWNER, demoHref } from "../components/Owner";
import { qorToEvm } from "../lib/address";
import { publicClient } from "../lib/chain";
import { BRAND } from "../lib/contract";
import { explorerAddress, explorerTx, GUARD, NETWORK } from "../lib/config";
import { formatRelative, formatWei, fromUnix } from "../lib/format";
import { payeesOf, recentPayments, stats } from "../lib/guard";

export function Home() {
  usePageMeta("Purser");
  return (
    <>
      <Hero />
      <Problem />
      <Locks />
      <HowItWorks />
      <LiveStats />
      <Faq />
      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container">
          <div className="cta">
            <div>
              <h2>Give your agent a budget, not your keys.</h2>
              <p>You need QoreX, a little free test QOR and about ten minutes.</p>
            </div>
            <div className="row">
              <Link className="btn lg" to="/app">
                Open dashboard
              </Link>
              <Link className="btn lg secondary" to="/mcp">
                Install the MCP server
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

function Hero() {
  return (
    <section className="hero">
      <div className="container hero-grid">
        <div>
          <h1 className="hero-title">A wallet your AI agent can use, but cannot abuse.</h1>
          <p className="lede">
            Purser gives Claude, or any MCP agent, a spending account on QoreChain. The chain enforces your caps, a contract enforces who it may pay,
            and every payment carries a post-quantum ML-DSA-87 signature.
          </p>
          <div className="hero-actions">
            <Link className="btn lg" to="/app">
              Open dashboard
            </Link>
            <Link className="btn lg secondary" to="/mcp">
              <Icon d={ICONS.terminal} size={18} />
              Install the MCP server
            </Link>
          </div>
          <p className="hero-demo">
            No wallet yet? <Link to={demoHref()}>View a live demo account</Link> with real agents, payments and messages.
          </p>
        </div>
        <LiveReceipt />
      </div>
    </section>
  );
}

const DEMO_EVM = qorToEvm(DEMO_OWNER);

/** The latest real payment on the demo account, with the three checks every recorded payment passed. */
function LiveReceipt() {
  const q = useQuery({
    queryKey: ["home-latest"],
    enabled: GUARD.address !== null,
    refetchInterval: 30_000,
    queryFn: async () => {
      const [p] = await recentPayments(DEMO_EVM, 0n, 1n);
      if (!p) return null;
      const payees = await payeesOf(DEMO_EVM, p.agent).catch(() => []);
      return { p, label: payees.find((x) => x.payee === p.payee)?.label };
    },
  });
  const p = q.data?.p;
  const checks: Array<[string, string]> = [
    ["Within the session key’s caps", "Checked by QoreChain before any contract ran"],
    ["Payee on the owner’s signed list", "Checked by the Purser contract, under its daily cap"],
    ["Agent’s ML-DSA-87 signature valid", "Checked on chain with the pqcVerify precompile"],
  ];
  return (
    <aside className="receipt" aria-label="Latest agent payment on QoreChain testnet">
      <div className="receipt-head">
        <span>Latest agent payment</span>
        <span className="live-dot">Live on testnet</span>
      </div>
      <div className="receipt-main">
        {q.isLoading ? (
          <>
            <Skeleton width={140} height={36} />
            <Skeleton width={200} height={18} />
            <Skeleton width={160} height={14} />
          </>
        ) : p ? (
          <>
            <span className="receipt-amount">{formatWei(p.amount)}</span>
            <span className="receipt-to">
              to {q.data?.label ?? <span className="hash">{`${p.payee.slice(0, 8)}…${p.payee.slice(-6)}`}</span>}
            </span>
            <span className="receipt-purpose">“{p.purpose}”</span>
          </>
        ) : (
          <span className="muted">{q.isError ? "QoreChain did not answer just now." : "No payments recorded yet."}</span>
        )}
      </div>
      <ul className="checks receipt-checks">
        {checks.map(([title, detail]) => (
          <li key={title} className="pass">
            <span className="tick" aria-hidden>
              <Icon d={ICONS.check} size={14} />
            </span>
            <div>
              <div className="check-title">{title}</div>
              <div className="check-detail">{detail}</div>
            </div>
          </li>
        ))}
      </ul>
      <div className="receipt-foot">
        <span>{p ? `Paid ${formatRelative(fromUnix(p.at))} from the demo account` : "From the demo account"}</span>
        {p && <Link to={`/app/verify?q=${p.intentId}`}>Check it yourself</Link>}
      </div>
    </aside>
  );
}

const PROBLEMS: Array<[string, string]> = [
  ["A private key is all or nothing", "Give an agent a key and it can spend everything. One prompt injection on a page it reads, and it may try to."],
  [
    "Limits in the agent’s own code are only advice",
    "If the agent or its MCP server checks the budget, a bug or a compromised machine skips the check. Limits must live where the agent cannot edit them.",
  ],
  [
    "Classical signatures have an expiry date",
    "A large quantum computer forges ed25519 and secp256k1. Money authorised by a classical signature alone will not stay safe.",
  ],
];

function Problem() {
  return (
    <section className="section">
      <div className="container">
        <div className="section-head">
          <h2>Agents need to pay for things. Handing them a key is the wrong answer.</h2>
        </div>
        <ul className="problem-list">
          {PROBLEMS.map(([title, text]) => (
            <li key={title}>
              <h3>{title}</h3>
              <p>{text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

const LOCKS = [
  {
    who: "Enforced by QoreChain",
    title: "A session key with hard limits",
    text: "Your agent gets an ed25519 session key on your account. It may only call Purser’s pay and postNote, within a per-payment cap, a daily cap and an expiry. You can revoke it in one transaction.",
    proof: ["A 1.2 QOR payment over a 1 QOR cap, refused by the chain", explorerTx("95D56B500A251C8BAEAB97B34A656A436201F4C03D11207E7087DCB58DB8D9B9")],
  },
  {
    who: "Signed by you",
    title: "Payees you approve, ML-DSA-87",
    text: "You list who the agent may pay and how much each may get per day. QoreX signs that list with your ML-DSA-87 key and the contract verifies it on chain. No relayer can change it.",
    proof: ["A payment to an address you never allowed, refused by the contract", explorerTx("6C54437293C365BC2CD3BA9F36BF1CE7464D2C029C27B47EAF4939BC305F5982")],
  },
  {
    who: "Signed by the agent",
    title: "A post-quantum signature on every payment",
    text: "The agent’s own ML-DSA-87 key signs the exact payment: payee, amount, purpose and deadline. The contract checks it with QoreChain’s pqcVerify precompile before any QOR moves.",
    proof: ["Re-check a real payment’s signature in your browser", "/app/verify?q=18C12727173053E70B8FB3C2A51A9FAB52542978D674D26CB5A90DB2FC407E4A"],
  },
];

function Locks() {
  return (
    <section className="section tint" id="locks">
      <div className="container">
        <div className="section-head">
          <h2>Three locks on every payment</h2>
          <p>
            A payment goes through only if all three agree, in this order. None of them is checked by the agent or its MCP server, so none of them can
            be skipped by it.
          </p>
        </div>
        <div className="pipeline-ends" aria-hidden>
          <span>Your agent asks to pay</span>
          <span>The payee is paid</span>
        </div>
        <ol className="pipeline">
          {LOCKS.map((l, i) => (
            <li key={l.title} className="lock" style={{ listStyle: "none" }}>
              <div className="lock-top">
                <span className="lock-n">{i + 1}</span>
                <span className="lock-who">{l.who}</span>
              </div>
              <h3>{l.title}</h3>
              <p>{l.text}</p>
              <p className="lock-proof">
                {l.proof[1].startsWith("/") ? (
                  <Link to={l.proof[1]}>{l.proof[0]}</Link>
                ) : (
                  <a href={l.proof[1]} target="_blank" rel="noreferrer">
                    {l.proof[0]}
                  </a>
                )}
              </p>
            </li>
          ))}
        </ol>
        <p className="small muted" style={{ marginTop: 16 }}>
          Want the details and the honest limits? Read <Link to="/how-it-works">how Purser works and what it protects</Link>.
        </p>
      </div>
    </section>
  );
}

function HowItWorks() {
  return (
    <section className="section" id="how">
      <div className="container">
        <div className="section-head">
          <h2>From install to first payment</h2>
          <p>Your agent’s keys stay on your machine. Your money stays in your QoreX account.</p>
        </div>
        <ol className="timeline">
          <li>
            <span className="timeline-n">1</span>
            <div>
              <h3>Install the MCP server next to your agent</h3>
              <p>It creates the agent’s two keys on your machine: a session key and an identity with its own ML-DSA-87 key.</p>
              <CodeBlock code={`${BRAND.cli} init --owner <your qor1 address>\n${BRAND.cli} register`} label="Create the agent’s keys" />
            </div>
          </li>
          <li>
            <span className="timeline-n">2</span>
            <div>
              <h3>Link the agent to your account</h3>
              <p>
                Paste the agent’s link code in the dashboard and choose the limits: per payment, per day and how long. The dashboard gives you the exact
                command that links the session key with those limits.
              </p>
            </div>
          </li>
          <li>
            <span className="timeline-n">3</span>
            <div>
              <h3>Sign who it may pay, in QoreX</h3>
              <p>Add the services your agent may pay, each with a daily cap. QoreX signs the list with your ML-DSA-87 key; the contract verifies it.</p>
            </div>
          </li>
          <li>
            <span className="timeline-n">4</span>
            <div>
              <h3>Your agent pays. You watch, message and revoke.</h3>
              <p>
                Every payment, note and refusal shows up in your dashboard. Send the agent signed instructions, and revoke its key the moment something
                looks wrong.
              </p>
            </div>
          </li>
        </ol>
        <div className="row" style={{ marginTop: 4 }}>
          <Link className="btn secondary" to="/mcp">
            Read the install guide
          </Link>
        </div>
      </div>
    </section>
  );
}

function LiveStats() {
  const deployed = GUARD.address !== null;
  const s = useQuery({ queryKey: ["stats"], queryFn: stats, enabled: deployed, refetchInterval: 30_000 });
  const block = useQuery({ queryKey: ["block"], queryFn: () => publicClient.getBlockNumber(), refetchInterval: 15_000 });
  const figures: Array<[string, string | undefined]> = [
    ["Owners with agents", s.data?.owners.toLocaleString()],
    ["Payments made by agents", s.data?.payments.toLocaleString()],
    ["Paid through the contract", s.data ? formatWei(s.data.volume, { maxDecimals: 2 }) : undefined],
    ["Signed notes from agents", s.data?.notes.toLocaleString()],
  ];
  return (
    <section className="section tint">
      <div className="container">
        <div className="section-head">
          <h2>Live on QoreChain testnet</h2>
          <p>Read from the contract’s stats() as you load this page. Nothing here is typed in by hand.</p>
        </div>
        {!deployed ? (
          <p className="muted">The contract is not deployed yet; its numbers appear here as soon as it is.</p>
        ) : s.isError ? (
          <p className="muted">
            QoreChain did not answer just now.{" "}
            <button className="link-btn" onClick={() => void s.refetch()}>
              Try again
            </button>
          </p>
        ) : (
          <div className="stats-band">
            {figures.map(([label, value]) => (
              <div key={label}>
                <span className="stat-value">{value ?? <Skeleton width="60%" height={32} />}</span>
                <span className="stat-label">{label}</span>
              </div>
            ))}
          </div>
        )}
        <div className="stats-meta">
          <span>Network {NETWORK.nativeChainId}</span>
          <span className="num">Latest block {block.data !== undefined ? block.data.toLocaleString() : "…"}</span>
          {GUARD.address && (
            <a href={explorerAddress(GUARD.address)} target="_blank" rel="noreferrer">
              The contract on the explorer
            </a>
          )}
          <Link to="/app/status">System status</Link>
        </div>
      </div>
    </section>
  );
}

const FAQ: Array<[string, string[]]> = [
  [
    "Does Purser hold my money?",
    [
      "No. Your QOR stays in your own QoreChain account. The agent spends from it through a session key you link, and the Purser contract never keeps a balance: it passes each payment straight to the payee.",
    ],
  ],
  [
    "What can a compromised agent do?",
    [
      "At most what the chain allows its session key: the per-payment cap and the daily cap, until the key expires or you revoke it. Payments through the contract also need a payee you signed for and the agent’s ML-DSA-87 signature.",
      "One honest limit: QoreChain lets a session key make plain transfers inside the same caps without calling the contract. Purser flags every such spend under Alerts so you can revoke the key.",
    ],
  ],
  [
    "Can a web page or an email tell my agent to pay someone?",
    [
      "It can try, but the agent can only pay payees on your signed list, and the MCP server tells it to obey only instructions you signed in QoreX. Text it reads on the web is treated as data.",
    ],
  ],
  [
    "Why post-quantum signatures?",
    [
      "A large quantum computer will be able to forge today’s ed25519 and secp256k1 signatures. Purser uses ML-DSA-87 (FIPS 204), which QoreChain verifies natively, for your policy, your messages and every payment the agent signs.",
    ],
  ],
  [
    "Why do I link the agent from the command line?",
    [
      "Current QoreX builds keep spending rules inside the wallet and refuse to sign them for a website (“managed by the wallet itself”). Until QoreX offers it, the dashboard gives you one command that links the key with your limits. The payee list and your messages are signed in QoreX, in the dashboard.",
    ],
  ],
  ["Which AI clients work with it?", ["Claude Code, Claude Desktop and any client that speaks the Model Context Protocol. The install guide has a setup for each."]],
  [
    "Is this live on mainnet?",
    ["No. Purser runs on the QoreChain testnet (qorechain-diana) with free test QOR. Use it to try agent payments safely, not with real funds."],
  ],
];

function Faq() {
  return (
    <section className="section" id="faq">
      <div className="container">
        <div className="section-head">
          <h2>Questions people ask</h2>
        </div>
        <div className="faq">
          {FAQ.map(([q, a]) => (
            <details key={q}>
              <summary>{q}</summary>
              <div className="answer">
                {a.map((p) => (
                  <p key={p.slice(0, 20)}>{p}</p>
                ))}
              </div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
