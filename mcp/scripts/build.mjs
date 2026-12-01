// Bundle the CLI + MCP server into one file: node mcp/dist/qoreguard.mjs
import { build } from "esbuild";
import { chmodSync } from "node:fs";

const out = new URL("../dist/qoreguard.mjs", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
await build({
  entryPoints: [new URL("../src/cli.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
  outfile: out,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: false,
  legalComments: "none",
  banner: {
    js: [
      "#!/usr/bin/env node",
      "import { createRequire as __qgCreateRequire } from 'node:module';",
      "const require = __qgCreateRequire(import.meta.url);",
    ].join("\n"),
  },
  logLevel: "warning",
});
try {
  chmodSync(out, 0o755);
} catch {}
console.log(`built ${out}`);
