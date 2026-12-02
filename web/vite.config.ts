import type { IncomingMessage } from "node:http";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

/**
 * Serve the API routes (server/routes/*.ts) in development. Each exports
 * Web-standard handlers named after HTTP methods; in production Vercel runs
 * the same routes, bundled by scripts/build-api.mjs, through api/**.js.
 * Nested paths map to dashed file names: /api/demo/forecast → demo-forecast.ts.
 */
function devApi(): Plugin {
  const readBody = (req: IncomingMessage) =>
    new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });

  return {
    name: "qoreguard-dev-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = (req.url ?? "").split("?")[0];
        const match = /^\/api\/([a-z-]+(?:\/[a-z-]+)?)\/?$/.exec(path);
        if (!match) return next();
        const route = match[1].replace("/", "-");
        try {
          let mod: Record<string, unknown>;
          try {
            mod = await server.ssrLoadModule(`/server/routes/${route}.ts`);
          } catch (err) {
            if (/Failed to load url|does not exist|Cannot find/i.test(String((err as Error)?.message))) {
              res.statusCode = 404;
              res.setHeader("content-type", "application/json");
              return res.end(JSON.stringify({ error: "NOT_FOUND", message: "No such API route." }));
            }
            throw err;
          }
          const handler = mod[req.method ?? "GET"];
          if (typeof handler !== "function") {
            res.statusCode = 405;
            return res.end();
          }
          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string") headers.set(k, v);
            else if (Array.isArray(v)) headers.set(k, v.join(", "));
          }
          const hasBody = req.method !== "GET" && req.method !== "HEAD";
          const request = new Request(`http://localhost${req.url}`, {
            method: req.method,
            headers,
            body: hasBody ? new Uint8Array(await readBody(req)) : undefined,
          });
          const response: Response = await (handler as (r: Request) => Promise<Response>)(request);
          res.statusCode = response.status;
          response.headers.forEach((v, k) => res.setHeader(k, v));
          res.end(Buffer.from(await response.arrayBuffer()));
        } catch (err) {
          server.ssrFixStacktrace(err as Error);
          next(err);
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // Server-only secrets for the dev API (never exposed: no VITE_ prefix).
  const env = loadEnv(mode, process.cwd(), "");
  for (const key of ["RELAYER_MNEMONIC", "DEMO_SECRET", "DEMO_PAYEE"]) {
    if (env[key] && !process.env[key]) process.env[key] = env[key];
  }

  return {
    plugins: [react(), devApi()],
    server: { port: 5173 },
    build: {
      target: "es2022",
      // The QoreChain SDK chunk (~550 KB gzip) is loaded on demand, only by the console pages.
      chunkSizeWarningLimit: 3000,
      rollupOptions: {
        output: {
          manualChunks: {
            react: ["react", "react-dom", "react-router-dom", "@tanstack/react-query"],
            viem: ["viem"],
          },
        },
      },
    },
  };
});
