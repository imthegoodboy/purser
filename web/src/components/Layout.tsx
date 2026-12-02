import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, ScrollRestoration, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { QOREX_DOWNLOAD_URLS } from "@qorechain/qorex-types";
import { shortAddress } from "../lib/address";
import { publicClient } from "../lib/chain";
import { explorerAddress, GUARD, NETWORK, REPO } from "../lib/config";
import { useAlerts, useApprovals } from "../lib/queries";
import { Brand, Icon, ICONS } from "./Bits";
import { demoHref, useAppHref, useOwner } from "./Owner";
import { WalletButton } from "./Wallet";

/** Scroll to #hash targets after navigation (React Router does not). */
function HashScroll() {
  const { hash, pathname } = useLocation();
  useEffect(() => {
    if (!hash) return;
    const el = document.getElementById(hash.slice(1));
    if (el) setTimeout(() => el.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  }, [hash, pathname]);
  return null;
}

function SkipLink() {
  return (
    <a className="visually-hidden skip-link" href="#content">
      Skip to content
    </a>
  );
}

/* ───────────────────────────── marketing site ───────────────────────────── */

const SITE_NAV: Array<[string, string]> = [
  ["/how-it-works", "How it works"],
  ["/mcp", "Install MCP"],
  ["/app/merchants", "For merchants"],
  ["/app/verify", "Verify"],
];

function SiteHeader() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname, location.hash]);
  return (
    <header className="site-header">
      <div className="container">
        <Brand />
        <nav className="site-nav" aria-label="Main">
          {SITE_NAV.map(([to, text]) => (
            <NavLink key={to} to={to}>
              {text}
            </NavLink>
          ))}
        </nav>
        <div className="header-actions">
          <Link className="demo-link" to={demoHref()}>
            Live demo
          </Link>
          <Link className="btn" to="/app">
            Open dashboard
          </Link>
          <button className="icon-btn menu-btn" aria-expanded={open} aria-controls="site-menu" aria-label="Menu" onClick={() => setOpen((o) => !o)}>
            <Icon d={open ? ICONS.x : ICONS.menu} size={20} />
          </button>
        </div>
      </div>
      <nav id="site-menu" className={`mobile-menu ${open ? "open" : ""}`} aria-label="Menu">
        {SITE_NAV.map(([to, text]) => (
          <Link key={to} to={to}>
            {text}
          </Link>
        ))}
        <Link to={demoHref()}>View the live demo account</Link>
        <Link to="/app" className="btn" style={{ marginTop: 8 }}>
          Open dashboard
        </Link>
      </nav>
    </header>
  );
}

function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-grid">
          <div className="footer-about">
            <Brand />
            <p>A post-quantum wallet for AI agents. Your agent can pay, within limits QoreChain enforces, and every instruction is signed with ML-DSA-87.</p>
          </div>
          <div>
            <h2>Product</h2>
            <ul>
              <li>
                <Link to="/app">Owner dashboard</Link>
              </li>
              <li>
                <Link to="/app/link">Link an agent</Link>
              </li>
              <li>
                <Link to="/mcp">Install the MCP server</Link>
              </li>
              <li>
                <Link to="/app/merchants">Accept agent payments</Link>
              </li>
              <li>
                <Link to={demoHref()}>Live demo account</Link>
              </li>
            </ul>
          </div>
          <div>
            <h2>Trust</h2>
            <ul>
              <li>
                <Link to="/how-it-works">Security and threat model</Link>
              </li>
              <li>
                <Link to="/app/verify">Verify a payment</Link>
              </li>
              <li>
                <Link to="/app/status">System status</Link>
              </li>
              <li>
                <a href={REPO} target="_blank" rel="noreferrer">
                  Source code on GitHub
                </a>
              </li>
              {GUARD.address && (
                <li>
                  <a href={explorerAddress(GUARD.address)} target="_blank" rel="noreferrer">
                    The contract on QoreChain
                  </a>
                </li>
              )}
            </ul>
          </div>
          <div>
            <h2>Network</h2>
            <ul>
              <li>QoreChain testnet ({NETWORK.nativeChainId})</li>
              <li>
                <a href={NETWORK.faucet} target="_blank" rel="noreferrer">
                  Free test QOR
                </a>
              </li>
              <li>
                <a href={QOREX_DOWNLOAD_URLS.chrome} target="_blank" rel="noreferrer">
                  Install QoreX
                </a>
              </li>
              <li>
                <a href={NETWORK.explorer} target="_blank" rel="noreferrer">
                  QoreChain explorer
                </a>
              </li>
            </ul>
          </div>
        </div>
        <div className="footer-fine">
          <span>Testnet only. No accounts, cookies or analytics: this site talks only to QoreChain and its own relayer.</span>
          <span>Built for Build Before Q-Day, 2026. MIT licensed.</span>
        </div>
      </div>
    </footer>
  );
}

export function SiteLayout() {
  return (
    <div className="site">
      <SkipLink />
      <SiteHeader />
      <main id="content">
        <Outlet />
      </main>
      <SiteFooter />
      <ScrollRestoration />
      <HashScroll />
    </div>
  );
}

/* ───────────────────────────── owner app ───────────────────────────── */

interface NavItem {
  to: string;
  text: string;
  icon: keyof typeof ICONS;
  end?: boolean;
}

const MAIN_NAV: NavItem[] = [
  { to: "/app", text: "Overview", icon: "grid", end: true },
  { to: "/app/agents", text: "Agents", icon: "bot" },
  { to: "/app/payments", text: "Payments", icon: "receipt" },
  { to: "/app/messages", text: "Messages", icon: "message" },
  { to: "/app/approvals", text: "Approvals", icon: "check" },
  { to: "/app/alerts", text: "Alerts", icon: "bell" },
];

const TOOL_NAV: NavItem[] = [
  { to: "/app/merchants", text: "Merchants", icon: "store" },
  { to: "/app/verify", text: "Verify", icon: "shieldCheck" },
  { to: "/app/status", text: "Status", icon: "pulse" },
];

/** Agent detail pages live under /app/agent/…: keep "Agents" highlighted there. */
function useIsActive() {
  const { pathname } = useLocation();
  return (item: NavItem) => {
    if (item.end) return pathname === item.to || pathname === `${item.to}/`;
    if (item.to === "/app/agents") return pathname.startsWith("/app/agents") || pathname.startsWith("/app/agent/") || pathname === "/app/link";
    return pathname.startsWith(item.to);
  };
}

function SideLink({ item, badge, badgeTone = "bad" }: { item: NavItem; badge?: number; badgeTone?: "bad" | "info" }) {
  const href = useAppHref();
  const isActive = useIsActive();
  const active = isActive(item);
  return (
    <Link to={href(item.to)} className={`side-link ${active ? "active" : ""}`} aria-current={active ? "page" : undefined}>
      <Icon d={ICONS[item.icon]} size={18} />
      {item.text}
      {badge ? (
        <span className={`badge ${badgeTone === "bad" ? "bad" : ""}`} aria-label={`${badge} open`}>
          {badge}
        </span>
      ) : null}
    </Link>
  );
}

function NetStatus() {
  const block = useQuery({ queryKey: ["block"], queryFn: () => publicClient.getBlockNumber(), refetchInterval: 15_000 });
  return (
    <Link to="/app/status" className="net-status" style={{ textDecoration: "none" }} aria-label="Network status">
      <span className="row" style={{ gap: 6 }}>
        <span className={block.isError ? "bad-text" : "live-dot"} aria-hidden={!block.isError}>
          {block.isError ? "Network unreachable" : ""}
        </span>
        <strong>QoreChain testnet</strong>
      </span>
      <span className="num">{block.data !== undefined ? `Block ${block.data.toLocaleString()}` : block.isError ? "Check your connection" : "Connecting…"}</span>
    </Link>
  );
}

function ViewingChip() {
  const { owner, readOnly, connected } = useOwner();
  if (!owner || !readOnly) return null;
  return (
    <span className="viewing">
      <Icon d={ICONS.eye} size={15} />
      <span>Viewing</span>
      <strong>{shortAddress(owner.address, 8, 4)}</strong>
      <Link to="/app">{connected ? "Your account" : "Exit"}</Link>
    </span>
  );
}

export function AppLayout() {
  const { owner, readOnly } = useOwner();
  const href = useAppHref();
  const isActive = useIsActive();
  const alerts = useAlerts(owner);
  const alertCount = alerts.active.length;
  const approvalCount = useApprovals(owner).pending.length;
  const badgeFor = (item: NavItem) => (item.to === "/app/alerts" ? alertCount : item.to === "/app/approvals" ? approvalCount : undefined);
  const [more, setMore] = useState(false);
  const location = useLocation();
  useEffect(() => setMore(false), [location.pathname]);

  const bottom: NavItem[] = [MAIN_NAV[0], MAIN_NAV[1], MAIN_NAV[2], MAIN_NAV[5]];
  const moreItems: NavItem[] = [MAIN_NAV[3], MAIN_NAV[4], ...TOOL_NAV];
  const moreActive = moreItems.some(isActive);

  return (
    <div className="app">
      <SkipLink />
      <aside className="sidebar" aria-label="Dashboard">
        <Brand />
        <nav className="side-group" aria-label="Your account">
          {MAIN_NAV.map((item) => (
            <SideLink key={item.to} item={item} badge={badgeFor(item)} badgeTone={item.to === "/app/approvals" ? "info" : "bad"} />
          ))}
        </nav>
        <nav className="side-group" aria-label="Tools">
          <span className="side-label">Tools</span>
          {TOOL_NAV.map((item) => (
            <SideLink key={item.to} item={item} />
          ))}
          <Link to="/mcp" className="side-link">
            <Icon d={ICONS.terminal} size={18} />
            Install MCP
          </Link>
        </nav>
        <div className="side-foot">
          {owner && !readOnly && (
            <Link className="btn block" to="/app/link">
              <Icon d={ICONS.plus} size={16} />
              Link an agent
            </Link>
          )}
          {!owner && (
            <Link className="btn secondary block" to={demoHref()}>
              <Icon d={ICONS.eye} size={16} />
              View live demo
            </Link>
          )}
          <NetStatus />
        </div>
      </aside>

      <div className="app-main">
        <header className="app-top">
          <Brand />
          <ViewingChip />
          <div className="app-top-right">
            <WalletButton compact />
          </div>
        </header>
        <main id="content" className="app-content">
          <Outlet />
        </main>
      </div>

      <nav className="bottom-nav" aria-label="Dashboard">
        {bottom.map((item) => (
          <Link key={item.to} to={href(item.to)} className={isActive(item) ? "active" : ""} aria-current={isActive(item) ? "page" : undefined}>
            <Icon d={ICONS[item.icon]} size={20} />
            {item.text}
            {item.to === "/app/alerts" && alertCount > 0 && <span className="badge bad">{alertCount}</span>}
          </Link>
        ))}
        <button className={moreActive ? "active" : ""} aria-expanded={more} aria-controls="more-sheet" onClick={() => setMore(true)}>
          <Icon d={ICONS.more} size={20} />
          More
          {approvalCount > 0 && <span className="badge">{approvalCount}</span>}
        </button>
      </nav>
      <div id="more-sheet" className={`more-sheet ${more ? "open" : ""}`} onMouseDown={(e) => e.target === e.currentTarget && setMore(false)}>
        {more && (
          <div className="more-panel" role="dialog" aria-label="More pages">
            <span className="more-grip" aria-hidden />
            {moreItems.map((item) => (
              <SideLink key={item.to} item={item} badge={badgeFor(item)} badgeTone="info" />
            ))}
            {owner && !readOnly && (
              <Link to="/app/link" className="side-link">
                <Icon d={ICONS.plus} size={18} />
                Link an agent
              </Link>
            )}
            <Link to="/mcp" className="side-link">
              <Icon d={ICONS.terminal} size={18} />
              Install MCP
            </Link>
            <Link to="/" className="side-link">
              <Icon d={ICONS.home} size={18} />
              Purser website
            </Link>
            <button className="btn secondary block" style={{ marginTop: 8 }} onClick={() => setMore(false)}>
              Close
            </button>
          </div>
        )}
      </div>
      <ScrollRestoration />
      <HashScroll />
    </div>
  );
}
