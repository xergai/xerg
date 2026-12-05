const express = require("express");
const Sentry = require("@sentry/node");

Sentry.init({ dsn: process.env.SENTRY_DSN });
const app = express();
app.get("/health", (req, res) => res.json({ ok: true }));
app.listen(process.env.PORT || 3000);
