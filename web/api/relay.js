// Vercel function entry. The route lives in server/routes/relay.ts and is
// bundled into server/dist/relay.mjs by scripts/build-api.mjs at install time.
export { POST } from "../server/dist/relay.mjs";
