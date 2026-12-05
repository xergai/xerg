import { Resend } from "resend";
import { env } from "./env";

const resend = new Resend(env().RESEND_API_KEY);

/** The weekly digest, sent on a schedule. */
export async function sendDigest(to: string[]) {
  const sailings = await fetch("https://api.tallyho.example/v1/sailings", { headers: { Authorization: `Bearer ${env().TALLYHO_API_KEY}` } });
  await resend.emails.send({ from: "digest@example.com", to, subject: "This week's sailings", text: await sailings.text() });
  return process.env.DIGEST_BATCH_SIZE ?? "50";
}
