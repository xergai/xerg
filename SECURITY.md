# Security

## Report a vulnerability

Email **security@xerg.ai**, or use "Report a vulnerability" on this repository's Security tab.
Please do not open a public issue for it.

Say what you found, in which version (`xerg --version`), and how to reproduce it. A proof of
concept helps. We reply to confirm we have it, keep you posted until it is fixed, and credit you if
you would like.

Please give us reasonable time to fix it before you share details.

## What is in scope

- The code in this repository and the `@xerg/xerg` package on npm.
- The claims the README makes: Xerg only reads, it keeps names and never values, and `scan`,
  `mcp`, `export` and `view` make no network call.

Hosted Xerg (app.xerg.ai and mcp.xerg.ai) is a separate service. Report a problem in it to the
same address.

## Supported versions

Fixes go into the newest version. Before 1.0 there are no maintenance branches.

## How Xerg handles what it reads

[What Xerg reads](https://xerg.ai/docs/what-xerg-reads) lists the files and the limits. The README
says what it never reads.
