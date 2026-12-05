/**
 * The vendors that connect by signing in (OAuth), by id: the keys of OAUTH_PROVIDERS in providers.ts,
 * without the code that reads each account. For code that only needs to know how a vendor connects
 * (the agent tools, which the CLI bundles too). A check in tests/e2e/golden.ts keeps the two lists equal.
 */
export const OAUTH_PROVIDER_IDS: readonly string[] = [
  "azure",
  "slack",
  "linear",
  "supabase",
  "cloudflare",
  "resend",
  "posthog",
  "vercel",
  "sentry",
  "stripe",
];
