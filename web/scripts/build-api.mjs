/**
 * build-api.mjs - bundle each API route into one self-contained ES module.
 *
 * The relayer depends on CosmJS (CommonJS) which loads ESM-only packages
 * (@noble/hashes v2). Node allows that mix, but Vercel's function loader does
 * not, so every route is bundled with all of its dependencies into
 * server/dist/<route>.mjs, and api/<route>.js only re-exports it.
 *
 *   node scripts/build-api.mjs
 */
import { build } from "esbuild";
import { readdirSync } from "node:fs";

const routes = readdirSync("server/routes").filter((f) => f.endsWith(".ts"));

await build({
  entryPoints: routes.map((f) => `server/routes/${f}`),
  outdir: "server/dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: false,
  legalComments: "none",
  logLevel: "warning",
  // CommonJS code inside an ESM bundle still calls require() for Node builtins.
  banner: {
    js: "import { createRequire as __qgCreateRequire } from 'node:module'; const require = __qgCreateRequire(import.meta.url);",
  },
});

console.log(`bundled ${routes.length} API routes into server/dist/`);
