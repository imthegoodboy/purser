// Vercel function entry. The route lives in server/routes/health.ts and is
// bundled into server/dist/health.mjs by scripts/build-api.mjs at install time.
export { GET } from "../server/dist/health.mjs";
