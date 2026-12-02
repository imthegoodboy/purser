import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, isRouteErrorResponse, Navigate, RouterProvider, useLocation, useRouteError } from "react-router-dom";
import { AppLayout, SiteLayout } from "./components/Layout";
import { WalletProvider } from "./components/Wallet";
import { AgentDetail } from "./pages/app/AgentDetail";
import { Alerts } from "./pages/app/Alerts";
import { Approvals } from "./pages/app/Approvals";
import { Agents } from "./pages/app/Agents";
import { Merchants } from "./pages/app/Merchants";
import { Messages } from "./pages/app/Messages";
import { Overview } from "./pages/app/Overview";
import { Payments } from "./pages/app/Payments";
import { Receipt } from "./pages/app/Receipt";
import { Status } from "./pages/app/Status";
import { Home } from "./pages/Home";
import { HowItWorks } from "./pages/HowItWorks";
import { LinkAgent } from "./pages/app/LinkAgent";
import { Mcp } from "./pages/Mcp";
import { NotFound } from "./pages/NotFound";
import { Verify } from "./pages/Verify";
import "./styles.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 2, refetchOnWindowFocus: true, staleTime: 5_000 },
  },
});

/** Never a blank page: if rendering fails, say so and offer a way back. */
function Crash() {
  const error = useRouteError();
  const message = isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : error instanceof Error ? error.message : String(error);
  return (
    <div className="site">
      <section className="notfound">
        <div className="container narrow stack">
          <span className="code">Error</span>
          <h1 className="section-title">Something broke on this page</h1>
          <p className="lede">Nothing on chain is affected and nothing was signed. Reload the page, or go back to the start.</p>
          <p className="hash">{message}</p>
          <div className="row">
            <button className="btn" onClick={() => window.location.reload()}>
              Reload
            </button>
            <a className="btn secondary" href="/">
              Back to QoreGuard
            </a>
          </div>
        </div>
      </section>
    </div>
  );
}

/** Old and short paths, kept working (with their query string). */
function Redirect({ to }: { to: string }) {
  const { search, hash } = useLocation();
  return <Navigate replace to={`${to}${search}${hash}`} />;
}

const router = createBrowserRouter([
  {
    element: <SiteLayout />,
    errorElement: <Crash />,
    children: [
      { path: "/", element: <Home /> },
      { path: "/how-it-works", element: <HowItWorks /> },
      { path: "/security", element: <Redirect to="/how-it-works" /> },
      { path: "/mcp", element: <Mcp /> },
      { path: "/install", element: <Redirect to="/mcp" /> },
      { path: "/verify", element: <Redirect to="/app/verify" /> },
      { path: "/merchants", element: <Redirect to="/app/merchants" /> },
      { path: "/status", element: <Redirect to="/app/status" /> },
      { path: "*", element: <NotFound /> },
    ],
  },
  {
    element: <AppLayout />,
    errorElement: <Crash />,
    children: [
      { path: "/app", element: <Overview /> },
      { path: "/app/agents", element: <Agents /> },
      { path: "/app/link", element: <LinkAgent /> },
      { path: "/app/payments", element: <Payments /> },
      { path: "/app/messages", element: <Messages /> },
      { path: "/app/alerts", element: <Alerts /> },
      { path: "/app/approvals", element: <Approvals /> },
      { path: "/app/merchants", element: <Merchants /> },
      { path: "/app/status", element: <Status /> },
      { path: "/app/payments/:intentId", element: <Receipt /> },
      { path: "/app/agent/:agent", element: <AgentDetail /> },
      { path: "/app/agents/:agent", element: <AgentDetail /> },
      { path: "/app/verify", element: <Verify /> },
    ],
  },
]);

const container = document.getElementById("root");
if (!container) throw new Error("Root element #root not found");

createRoot(container).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <WalletProvider>
        <RouterProvider router={router} />
      </WalletProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
