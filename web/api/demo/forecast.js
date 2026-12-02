// Vercel function entry for /api/demo/forecast. The route lives in
// server/routes/demo-forecast.ts and is bundled into server/dist/demo-forecast.mjs
// by scripts/build-api.mjs at install time.
export { GET, OPTIONS } from "../../server/dist/demo-forecast.mjs";
