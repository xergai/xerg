# harbor

A made-up repo for `tests/e2e/env-names.ts` and `scripts/audit-env-names.ts`. Nothing installs or
runs it. It names two keys the way real repos do, so the suite can check that Xerg finds every app
that reads them:

- `RESEND_API_KEY`: `apps/portal` lists it in an example env file. `apps/jobs` has no example env
  file and declares it in `src/env.ts`.
- `TALLYHO_API_KEY`: `apps/gateway` names it only in its Dockerfile. The Helm chart in
  `charts/harbor` names it in `values.yaml` and one template.

`apps/jobs/.env.test` is a committed env file that is not an example. Xerg never reads one.
