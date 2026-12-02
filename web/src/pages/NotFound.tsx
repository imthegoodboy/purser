import { Link, useLocation } from "react-router-dom";
import { usePageMeta } from "../components/Meta";
import { demoHref } from "../components/Owner";

export function NotFound() {
  usePageMeta("Page not found");
  const { pathname } = useLocation();
  return (
    <section className="notfound">
      <div className="container narrow stack">
        <span className="code">404</span>
        <h1 className="section-title">There is no page at this address</h1>
        <p className="lede">
          <span className="mono" style={{ fontSize: "0.9em" }}>
            {pathname}
          </span>{" "}
          does not exist on QoreGuard. It may have moved when the dashboard was reorganised.
        </p>
        <div className="row" style={{ marginTop: 8 }}>
          <Link className="btn" to="/">
            Go to the home page
          </Link>
          <Link className="btn secondary" to="/app">
            Open the dashboard
          </Link>
          <Link className="btn ghost" to={demoHref()}>
            View the live demo account
          </Link>
        </div>
      </div>
    </section>
  );
}
