import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, isRouteErrorResponse, Link, RouterProvider, useRouteError } from "react-router-dom";
import { Layout } from "./components/Layout";
import { WalletProvider } from "./components/Wallet";
import { AgentPage } from "./pages/AgentPage";
import { Console } from "./pages/Console";
import { Home } from "./pages/Home";
import { LinkAgent } from "./pages/LinkAgent";
import { Mcp } from "./pages/Mcp";
import { Verify } from "./pages/Verify";
import "./styles.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 2, refetchOnWindowFocus: true, staleTime: 5_000 },
  },
});

function NotFound() {
  return (
    <div className="wrap page stack" style={{ maxWidth: 560 }}>
      <h1 className="title">Page not found</h1>
      <p className="muted">There is nothing at this address.</p>
      <p className="row">
        <Link className="btn" to="/">
          Back to QoreGuard
        </Link>
        <Link to="/app">Open the console</Link>
      </p>
    </div>
  );
}

/** Never a blank page: if rendering fails, say so and offer a way back. */
function Crash() {
  const error = useRouteError();
  const message = isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : error instanceof Error ? error.message : String(error);
  return (
    <div className="site">
      <div className="wrap page stack" style={{ maxWidth: 640 }}>
        <h1 className="title">Something broke on this page</h1>
        <p className="muted">
          Nothing on chain is affected and nothing was signed. Reload the page, or go back to the start. If it keeps happening, the
          message below helps us find the cause.
        </p>
        <p className="hash">{message}</p>
        <p className="row">
          <button className="btn" onClick={() => window.location.reload()}>
            Reload
          </button>
          <a href="/">Back to QoreGuard</a>
        </p>
      </div>
    </div>
  );
}

const router = createBrowserRouter([
  {
    element: <Layout />,
    errorElement: <Crash />,
    children: [
      { path: "/", element: <Home /> },
      { path: "/app", element: <Console /> },
      { path: "/app/link", element: <LinkAgent /> },
      { path: "/app/agent/:agent", element: <AgentPage /> },
      { path: "/verify", element: <Verify /> },
      { path: "/mcp", element: <Mcp /> },
      { path: "*", element: <NotFound /> },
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
