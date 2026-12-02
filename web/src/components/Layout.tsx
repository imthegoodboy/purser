import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, ScrollRestoration, useLocation } from "react-router-dom";
import { QOREX_DOWNLOAD_URLS } from "@qorechain/qorex-types";
import { explorerAddress, GUARD, NETWORK, REPO } from "../lib/config";
import { Mark } from "./Bits";
import { WalletButton } from "./Wallet";

const LINKS: Array<[string, string]> = [
  ["/#how", "How it works"],
  ["/mcp", "Install MCP"],
  ["/verify", "Verify"],
  ["/app", "Console"],
];

function NavBar() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname, location.hash]);

  return (
    <header className="nav-bar">
      <div className="wrap">
        <Link to="/" className="wordmark" aria-label="QoreGuard home">
          <Mark />
          QoreGuard
        </Link>
        <nav className="nav-links" aria-label="Main">
          {LINKS.map(([to, text]) =>
            to.includes("#") ? (
              <Link key={to} to={to}>
                {text}
              </Link>
            ) : (
              <NavLink key={to} to={to} end={to === "/app" ? false : undefined}>
                {text}
              </NavLink>
            ),
          )}
        </nav>
        <div className="nav-actions">
          <WalletButton />
          <button className="nav-toggle" aria-expanded={open} aria-controls="nav-sheet" aria-label="Menu" onClick={() => setOpen((o) => !o)}>
            <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
              {open ? (
                <path d="M5 5l12 12M17 5L5 17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              ) : (
                <path d="M3 7h16M3 15h16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              )}
            </svg>
          </button>
        </div>
      </div>
      <nav id="nav-sheet" className={`nav-sheet ${open ? "open" : ""}`} aria-label="Menu">
        {LINKS.map(([to, text]) => (
          <Link key={to} to={to}>
            {text}
          </Link>
        ))}
      </nav>
    </header>
  );
}

function Footer() {
  return (
    <footer className="footer">
      <div className="wrap">
        <div className="footer-top">
          <div className="footer-brand">
            <Link to="/" className="wordmark" aria-label="QoreGuard home">
              <Mark />
              QoreGuard
            </Link>
            <p>A wallet your AI agent can use but cannot abuse. Limits enforced by QoreChain, every instruction signed with ML-DSA-87.</p>
          </div>
          <div>
            <h2>Product</h2>
            <ul>
              <li>
                <Link to="/app">Owner console</Link>
              </li>
              <li>
                <Link to="/app/link">Link an agent</Link>
              </li>
              <li>
                <Link to="/mcp">Install the MCP server</Link>
              </li>
              <li>
                <Link to="/verify">Verify a payment</Link>
              </li>
            </ul>
          </div>
          <div>
            <h2>Check our work</h2>
            <ul>
              <li>
                <a href={REPO} target="_blank" rel="noreferrer">
                  Source code on GitHub
                </a>
              </li>
              <li>
                {GUARD.address ? (
                  <a href={explorerAddress(GUARD.address)} target="_blank" rel="noreferrer">
                    The contract on QoreChain
                  </a>
                ) : (
                  <span>Contract: not deployed yet</span>
                )}
              </li>
              <li>
                <a href="/api/health" target="_blank" rel="noreferrer">
                  Relayer status
                </a>
              </li>
            </ul>
          </div>
          <div>
            <h2>Network</h2>
            <ul>
              <li>QoreChain testnet, {NETWORK.nativeChainId}</li>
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
            </ul>
          </div>
        </div>
        <div className="footer-fine">
          <span>Testnet only. No accounts, cookies or analytics: this page talks only to QoreChain and its own relayer.</span>
          <span>Built for Build Before Q-Day, 2026.</span>
        </div>
      </div>
    </footer>
  );
}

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

export function Layout() {
  return (
    <div className="site">
      <a className="visually-hidden skip-link" href="#content">
        Skip to content
      </a>
      <NavBar />
      <main id="content">
        <Outlet />
      </main>
      <Footer />
      <ScrollRestoration />
      <HashScroll />
    </div>
  );
}
