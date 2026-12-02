# Use Purser with your AI agent

Purser is a standard [Model Context Protocol](https://modelcontextprotocol.io) server. It
works with any client that speaks MCP over **stdio** (the client starts it) or over
**Streamable HTTP** (the client connects to a URL). Build it once:

```sh
pnpm install --filter purser-mcp... && pnpm --filter purser-mcp build
node mcp/dist/purser.mjs init --owner <your qor1 address>   # then fund, register, link (see README)
```

Below, `<repo>` is the absolute path of your clone. On Windows use forward slashes or
escaped backslashes in JSON (`C:/Users/you/purser/mcp/dist/purser.mjs`).

## Claude Code

```sh
claude mcp add purser -- node <repo>/mcp/dist/purser.mjs mcp
```

Or open the repository folder: its `.mcp.json` already declares the server.

## Claude Desktop

`claude_desktop_config.json` (Settings → Developer → Edit config):

```json
{ "mcpServers": { "purser": { "command": "node", "args": ["<repo>/mcp/dist/purser.mjs", "mcp"] } } }
```

## Cursor

`~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{ "mcpServers": { "purser": { "command": "node", "args": ["<repo>/mcp/dist/purser.mjs", "mcp"] } } }
```

## VS Code (GitHub Copilot agent mode)

This repository ships `.vscode/mcp.json`; elsewhere:

```json
{ "servers": { "purser": { "type": "stdio", "command": "node", "args": ["<repo>/mcp/dist/purser.mjs", "mcp"] } } }
```

## Windsurf

`~/.codeium/windsurf/mcp_config.json`:

```json
{ "mcpServers": { "purser": { "command": "node", "args": ["<repo>/mcp/dist/purser.mjs", "mcp"] } } }
```

## Cline / Roo Code

MCP Servers → Configure → `cline_mcp_settings.json`:

```json
{ "mcpServers": { "purser": { "command": "node", "args": ["<repo>/mcp/dist/purser.mjs", "mcp"], "disabled": false } } }
```

## OpenAI Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.purser]
command = "node"
args = ["<repo>/mcp/dist/purser.mjs", "mcp"]
```

## Gemini CLI

`~/.gemini/settings.json`:

```json
{ "mcpServers": { "purser": { "command": "node", "args": ["<repo>/mcp/dist/purser.mjs", "mcp"] } } }
```

## Clients that connect by URL (agent frameworks, remote setups)

```sh
node mcp/dist/purser.mjs mcp --http --port 3333
# → http://127.0.0.1:3333/mcp  (Streamable HTTP, stateless; GET /health for a check)
```

It binds to localhost and refuses other `Host` headers (DNS-rebinding protection). To serve
it on another interface, set `PURSER_MCP_TOKEN` and send `Authorization: Bearer <token>`:

```sh
PURSER_MCP_TOKEN=$(openssl rand -hex 24) node mcp/dist/purser.mjs mcp --http --host 0.0.0.0 --port 3333
```

Examples: the OpenAI Agents SDK (`MCPServerStreamableHttp(params={"url": "http://127.0.0.1:3333/mcp"})`),
LangChain's MCP adapters (`transport: "streamable_http"`), or the MCP Inspector
(`npx @modelcontextprotocol/inspector`, transport "Streamable HTTP").

## Several agents on one machine

Each agent has its own keys and owner. Give each its own home:

```json
{ "mcpServers": {
  "purser-research": { "command": "node", "args": ["<repo>/mcp/dist/purser.mjs", "mcp"], "env": { "PURSER_HOME": "/home/you/.purser-research" } },
  "purser-shopping": { "command": "node", "args": ["<repo>/mcp/dist/purser.mjs", "mcp"], "env": { "PURSER_HOME": "/home/you/.purser-shopping" } }
} }
```

## What the agent sees

11 tools (`guard_status`, `list_payees`, `pay`, `request_approval`, `fetch_paid`,
`list_payments`, `send_note`, `read_owner_messages`, `sign_message`, `verify_message`,
`check_transaction`) and server instructions telling it to obey only the owner's signed
instructions and to treat refusals as final. Tested with the official MCP TypeScript client
over stdio and Streamable HTTP (`pnpm --filter purser-mcp test`) and with a real Claude Code
session ([AGENT_RUN.md](AGENT_RUN.md)).
