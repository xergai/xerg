// The variables the jobs app reads, declared in one place. This app has no example env file.
const text = (name: string, fallback = "") => process.env[name] ?? fallback;

export const env = () => ({
  RESEND_API_KEY: text("RESEND_API_KEY"),
  TALLYHO_API_KEY: text("TALLYHO_API_KEY"),
  JOBS_QUEUE_URL: text("JOBS_QUEUE_URL", "http://localhost:6000"),
  // DIGEST_HOUR_OLD: text("DIGEST_HOUR_OLD"), no longer read
});
