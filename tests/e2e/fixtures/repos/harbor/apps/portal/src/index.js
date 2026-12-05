import { Resend } from "resend";

const resend = new Resend(process.env.RESEND_API_KEY);

export function welcome(to) {
  return resend.emails.send({ from: "harbor@example.com", to, subject: "Welcome aboard", text: "Your berth is ready." });
}
