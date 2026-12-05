import { createInterface } from "node:readline";
import { answer, rpcError, type McpMessage, type McpServer } from "@/lib/agent/mcp";

/**
 * MCP over stdio: one JSON-RPC message (or batch) per line in, one per line out, in order. Only
 * protocol goes to stdout; anything else goes to stderr. Ends when the client closes stdin.
 */
export function serveStdio(server: McpServer, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<void> {
  const send = (msg: unknown) => output.write(`${JSON.stringify(msg)}\n`);
  let queue = Promise.resolve();
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on("line", (line) => {
    queue = queue.then(async () => {
      const text = line.trim();
      if (!text) return;
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        send(rpcError(null, -32700, "Parse error: send JSON-RPC 2.0, one message per line."));
        return;
      }
      const batch = Array.isArray(body);
      const out = await answer((batch ? body : [body]) as McpMessage[], server);
      if (!out.length) return;
      send(batch ? out : out[0]);
    });
  });
  return new Promise((done) => lines.on("close", () => void queue.then(done)));
}
