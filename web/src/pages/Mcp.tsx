import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { CodeBlock, CopyButton, Note, Segmented } from "../components/Bits";
import { usePageMeta } from "../components/Meta";
import { BRAND } from "../lib/contract";
import { NETWORK } from "../lib/config";

const TOOLS: Array<[string, string]> = [
  ["guard_status", "The agent’s limits, payees, what is left today and when its key expires, read from the chain."],
  ["list_payees", "Who you allow the agent to pay, with each payee’s daily cap and what is left of it today."],
  ["pay", "Pay an allowed payee. The agent signs with ML-DSA-87; the chain and the contract check every limit."],
  ["fetch_paid", "Fetch a URL that answers HTTP 402: pay its invoice through Purser, up to a maximum you give, then fetch the result."],
  ["send_note", "Send you a short note, signed with the agent’s ML-DSA-87 key and verified by the contract."],
  ["read_owner_messages", "Read your instructions: only messages you signed in QoreX, verified by the chain and again locally."],
  ["sign_message", "Sign any text with the agent’s hybrid ML-DSA-87 key (QoreSign), so others can check it came from this agent."],
  ["verify_message", "Check a QoreSign signature against the signer’s key registered on QoreChain."],
  ["check_transaction", "Look up a QoreChain transaction: was it signed post-quantum, refused, and does the agent’s signature verify."],
];

const PROMPTS = [
  "What can you spend today, and who are you allowed to pay?",
  "Get me the 3-day forecast for Lisbon from the Purser demo API. It costs 0.1 QOR.",
  "Pay Weather API 0.5 QOR for this month’s credits, then send me a note with the transaction.",
  "Check whether I left you any instructions before you buy anything.",
];

type Client = "code" | "desktop" | "other";

const serverJson = (path: string) =>
  JSON.stringify({ mcpServers: { [BRAND.mcpName]: { command: "node", args: [`${path}/mcp/dist/purser.mjs`, "mcp"] } } }, null, 2);

export function Mcp() {
  usePageMeta("Install the MCP server", "Give Claude Code, Claude Desktop or any MCP client a Purser wallet: install the MCP server, create the agent’s keys and link it.");
  const [client, setClient] = useState<Client>("code");
  return (
    <>
      <section className="page-hero">
        <div className="container narrow">
          <p className="crumb">Install guide</p>
          <h1>Give your agent a Purser wallet</h1>
          <p className="lede">
            The Purser MCP server runs on your machine next to your agent. It holds the agent’s keys and gives it tools to pay, report back and read
            your instructions. The limits are enforced by QoreChain, not by this server.
          </p>
        </div>
      </section>
      <div className="container narrow stack-lg" style={{ paddingTop: 40, paddingBottom: 72 }}>
        <section className="card card-pad">
          <h2 className="card-title" style={{ marginBottom: 12 }}>
            What you need
          </h2>
          <ul className="checks">
            <Need title="Node.js 20 or later, and pnpm" detail="Everything runs locally; nothing is downloaded at run time." />
            <Need
              title="QoreX with a little test QOR"
              detail={
                <>
                  Your owner account. Free test QOR from the{" "}
                  <a href={NETWORK.faucet} target="_blank" rel="noreferrer">
                    QoreChain faucet
                  </a>
                  .
                </>
              }
            />
            <Need title="An MCP client" detail="Claude Code, Claude Desktop or any client that speaks the Model Context Protocol." />
          </ul>
        </section>

        <ol className="install-steps" style={{ padding: 0 }}>
          <Step n={1} title="Install from the source">
            <CodeBlock code={`git clone ${BRAND.repo}\ncd purser\npnpm install\npnpm --filter ./mcp build`} label="Install commands" />
          </Step>

          <Step n={2} title="Create the agent’s keys">
            <p className="muted">Use your own QoreX address (qor1…) as the owner. The agent will spend from that account, within your limits.</p>
            <CodeBlock code={`${BRAND.cli} init --owner <your qor1 address> --label "Claude Code"`} label="Create keys" />
            <p className="xs muted">
              Keys are written to <code>~/.purser/agent.json</code>, readable only by you (set <code>{BRAND.homeEnv}</code> to keep them elsewhere).
              Testnet only.
            </p>
          </Step>

          <Step n={3} title="Fund the agent identity and register its key">
            <p className="muted">
              The identity pays the network fees for the agent, so it needs a little test QOR. Send some to the address <code>whoami</code> prints, then
              register its ML-DSA-87 key once.
            </p>
            <CodeBlock code={`${BRAND.cli} whoami\n${BRAND.cli} register`} label="Fund and register" />
          </Step>

          <Step n={4} title="Link the agent to your account">
            <p className="muted">
              Print the link code and paste it in the dashboard. You choose the limits there; the dashboard gives you the exact command that links the
              session key, then you sign the payee list in QoreX.
            </p>
            <CodeBlock code={`${BRAND.cli} link-code`} label="Print the link code" />
            <div className="row">
              <Link className="btn" to="/app/link">
                Paste the link code
              </Link>
              <span className="xs muted">Codes start with “pr1:” and hold no secret.</span>
            </div>
          </Step>

          <Step n={5} title="Add the server to your MCP client">
            <Segmented<Client>
              label="MCP client"
              value={client}
              onChange={setClient}
              options={[
                ["code", "Claude Code"],
                ["desktop", "Claude Desktop"],
                ["other", "Other MCP clients"],
              ]}
            />
            {client === "code" && (
              <div className="stack-sm">
                <p className="muted">From the repository folder, add the server to Claude Code:</p>
                <CodeBlock code={`claude mcp add ${BRAND.mcpName} -- node "$PWD/mcp/dist/purser.mjs" mcp`} label="Claude Code command" />
                <p className="xs muted">
                  Or open Claude Code inside the repository: its <code>.mcp.json</code> already registers the server. Check it with <code>/mcp</code>.
                </p>
              </div>
            )}
            {client === "desktop" && (
              <div className="stack-sm">
                <p className="muted">
                  Open Settings, Developer, Edit Config, and add this to <code>claude_desktop_config.json</code> with the full path to your clone:
                </p>
                <CodeBlock code={serverJson("/path/to/purser")} label="Claude Desktop config" />
                <p className="xs muted">
                  On Windows use forward slashes, like <code>C:/Users/you/purser</code>. Restart Claude Desktop after saving.
                </p>
              </div>
            )}
            {client === "other" && (
              <div className="stack-sm">
                <p className="muted">Any MCP client that starts stdio servers. The command is:</p>
                <CodeBlock code={`node /path/to/purser/mcp/dist/purser.mjs mcp`} label="Server command" />
                <p className="muted">Most clients accept the same JSON shape:</p>
                <CodeBlock code={serverJson("/path/to/purser")} label="MCP config" />
              </div>
            )}
          </Step>
        </ol>

        <section className="card">
          <div className="card-head">
            <h2 className="card-title">Tools your agent gets</h2>
            <span className="card-sub">{TOOLS.length} tools</span>
          </div>
          <div className="table-wrap">
            <table className="table tools-table">
              <tbody>
                {TOOLS.map(([name, text]) => (
                  <tr key={name}>
                    <td>
                      <code>{name}</code>
                    </td>
                    <td className="muted">{text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2 className="card-title">Try it</h2>
            <span className="card-sub">Ask in plain words; the agent picks the tools</span>
          </div>
          <ul className="prompt-list">
            {PROMPTS.map((p) => (
              <li key={p}>
                <span>“{p}”</span>
                <CopyButton value={p} label="prompt" />
              </li>
            ))}
          </ul>
          <div className="card-foot">
            The demo API at <code>/api/demo/forecast?city=Lisbon</code> answers HTTP 402 with an invoice; <code>fetch_paid</code> pays it through Purser
            and fetches the real forecast. See it on the <Link to="/app/merchants">merchants page</Link>.
          </div>
        </section>

        <Note tone="brand">
          <strong>Testnet only.</strong>
          <span>
            The agent’s keys sit in a local file. Purser limits what a stolen key can do, and you can revoke it from the dashboard at any time, but use
            it with test QOR only.
          </span>
        </Note>
      </div>
    </>
  );
}

function Need({ title, detail }: { title: string; detail: ReactNode }) {
  return (
    <li className="pass">
      <span className="tick" aria-hidden>
        ✓
      </span>
      <div>
        <div className="check-title">{title}</div>
        <div className="check-detail">{detail}</div>
      </div>
    </li>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="card install-step" style={{ listStyle: "none" }}>
      <span className="n" aria-hidden>
        {n}
      </span>
      <div className="stack-sm" style={{ gap: 12 }}>
        <h2>
          <span className="visually-hidden">Step {n}: </span>
          {title}
        </h2>
        {children}
      </div>
    </li>
  );
}
