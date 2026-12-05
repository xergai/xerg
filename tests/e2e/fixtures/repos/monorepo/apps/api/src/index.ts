import { Hono } from "hono";
import { Resend } from "resend";
import { Redis } from "@upstash/redis/cloudflare";

const app = new Hono();

app.post("/invite", async (c) => {
  const resend = new Resend(c.env.RESEND_API_KEY);
  await resend.emails.send({ from: "hi@acme.example", to: "someone@acme.example", subject: "Welcome", text: "Hi" });
  return c.json({ ok: true });
});

app.get("/count", async (c) => c.json({ n: await Redis.fromEnv(c.env).incr("count") }));

export default app;
