import { createServer } from "node:http";
import { upstreamKey } from "./config.js";

createServer((req, res) => {
  res.setHeader("x-upstream", upstreamKey ? "ready" : "missing");
  res.end("ok");
}).listen(8080);
