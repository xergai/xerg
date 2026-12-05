// Loaded with node --import: records, then refuses, every attempt to reach the network: DNS lookups,
// TCP and TLS connections (other than loopback), HTTP(S) requests and fetch. Attempts go to the file
// named by XERG_NET_LOG, one JSON line each, so a test can assert there were none.
import { appendFileSync } from "node:fs";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

const log = process.env.XERG_NET_LOG;
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|localhost)$/i;

function refuse(kind, target) {
  const entry = { kind, target: String(target), pid: process.pid, argv: process.argv.slice(2).join(" ") };
  if (log) appendFileSync(log, `${JSON.stringify(entry)}\n`);
  const err = new Error(`no network: ${kind} ${target}`);
  err.code = "XERG_NO_NETWORK";
  throw err;
}

const hostOf = (args) => {
  const [a, b] = args;
  if (a && typeof a === "object" && !Array.isArray(a)) return a.path ? null : (a.host ?? a.hostname ?? "localhost");
  if (typeof a === "number") return typeof b === "string" ? b : "localhost";
  return typeof a === "string" && !/^\d+$/.test(a) ? (a.startsWith("/") || a.startsWith("\\\\") ? null : a) : "localhost";
};

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const host = hostOf(Array.isArray(args[0]) ? args[0] : args);
  if (host !== null && !LOOPBACK.test(host)) refuse("connect", host);
  return realConnect.apply(this, args);
};
const realTls = tls.connect;
tls.connect = function (...args) {
  const host = hostOf(args);
  if (host !== null && !LOOPBACK.test(host)) refuse("tls", host);
  return realTls.apply(this, args);
};
for (const name of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny"]) {
  const real = dns[name];
  dns[name] = function (host, ...rest) {
    if (!LOOPBACK.test(String(host))) refuse(`dns.${name}`, host);
    return real.call(this, host, ...rest);
  };
  const realP = dns.promises[name];
  dns.promises[name] = function (host, ...rest) {
    if (!LOOPBACK.test(String(host))) refuse(`dns.promises.${name}`, host);
    return realP.call(this, host, ...rest);
  };
}
for (const mod of [http, https]) {
  for (const name of ["request", "get"]) {
    const real = mod[name];
    mod[name] = function (...args) {
      const u = args[0];
      const host = typeof u === "string" ? new URL(u).hostname : u instanceof URL ? u.hostname : (u?.hostname ?? u?.host ?? "localhost");
      if (!LOOPBACK.test(String(host).replace(/^\[|\]$/g, ""))) refuse(`${mod === http ? "http" : "https"}.${name}`, host);
      return real.apply(this, args);
    };
  }
}
const realFetch = globalThis.fetch;
globalThis.fetch = function (input, init) {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (!LOOPBACK.test(url.hostname.replace(/^\[|\]$/g, ""))) {
    try {
      refuse("fetch", url.href);
    } catch (err) {
      return Promise.reject(err);
    }
  }
  return realFetch(input, init);
};
