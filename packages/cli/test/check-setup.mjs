// Run before the tests (npm test runs it first). mcp.test.ts uses a real MCP client, which
// `npm run setup` installs in test/deps from its own lockfile. Where it is missing this says so in
// one line and stops. It installs nothing itself, so the tests still make no network call.
import { existsSync } from "node:fs";

if (!existsSync(new URL("./deps/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js", import.meta.url))) {
  console.error("Run npm run setup first: the tests use the MCP client it installs in packages/cli/test/deps.");
  process.exit(1);
}
