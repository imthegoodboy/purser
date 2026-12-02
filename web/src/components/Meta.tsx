import { useEffect } from "react";

const DEFAULT_DESCRIPTION =
  "Give your AI agent a QoreChain wallet with limits the chain enforces: per-payment and daily caps, payees you sign with ML-DSA-87, and a post-quantum signature on every payment.";

/** Set the document title and meta description for a page. */
export function usePageMeta(title: string, description = DEFAULT_DESCRIPTION) {
  useEffect(() => {
    document.title = title === "QoreGuard" ? "QoreGuard: a wallet your AI agent can use but cannot abuse" : `${title} | QoreGuard`;
    const set = (selector: string, attr: string, value: string) => {
      const el = document.querySelector<HTMLMetaElement>(selector);
      if (el) el.setAttribute(attr, value);
    };
    set('meta[name="description"]', "content", description);
    set('meta[property="og:title"]', "content", document.title);
    set('meta[property="og:description"]', "content", description);
  }, [title, description]);
}
