# Hosted Kubernetes / Flux collection

The collector, its scope file and what it reads are in [KUBERNETES.md](KUBERNETES.md). This page is the hosted part: `upload-kubernetes.mjs` collects the same restricted metadata and sends it to hosted Xerg.

It is a script you run from a checkout of this repository, with Node.js and `kubectl`. It is not one of `xerg`'s commands and it is not in the package's npm tarball, so installing the package never brings it. It reaches hosted Xerg only when you run it with a token: without `XERG_COLLECTOR_TOKEN` and `--upload-to` it stops before it reads anything. It asks whether a collection is due and, when one is, sends only what the collector collected, under the scope file you reviewed.

## Explicit hosted collection

In a workspace, configure a Kubernetes source with this same allowlist and create its seven-day scoped collector credential. Schedule the following in your environment, loading the credential from your secret manager:

```sh
node packages/observer/upload-kubernetes.mjs scope.json explicit-kubectl-context --upload-to https://app.xerg.ai
```

The process reads `XERG_COLLECTOR_TOKEN`. Never place the credential in the scope file or source control. There is no default upload destination. The server's requested scope must exactly match the local allowlist before collection. Credentials are source/version bound, expire after seven days and can be revoked; reconfiguring the source invalidates old credentials. The server supplies due work within the source's attempt budget, with a default fifteen-minute policy. Collection does not happen until this process is actually scheduled and running.

Hosted imports and notifications are separately opt-in. Customer authorization is required before pointing the collector at a customer's cluster. Controlled fixture tests are not authorization or proof of customer coverage.
