// Tap Theory: serves the site and sends every sign-up and message to a Google Sheet,
// which also emails info@taptheory.co (see apps-script.gs).
// SHEET_WEBHOOK_URL + SHEET_SECRET come from Railway variables.
// Optional backup: add the Postgres plugin and set DATABASE_URL.
const express = require("express");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const SHEET_URL = process.env.SHEET_WEBHOOK_URL || "";
const SHEET_SECRET = process.env.SHEET_SECRET || "";

let pool = null;
if (process.env.DATABASE_URL) {
  const { Pool } = require("pg");
  pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === "off" ? false : { rejectUnauthorized: false } });
}
const FILE = process.env.DATA_FILE || path.join(__dirname, "data", "submissions.jsonl");

async function init() {
  if (pool) await pool.query("CREATE TABLE IF NOT EXISTS submissions (id SERIAL PRIMARY KEY, kind TEXT NOT NULL, data JSONB NOT NULL, created_at TIMESTAMPTZ DEFAULT now())");
  else fs.mkdirSync(path.dirname(FILE), { recursive: true });
}
async function save(kind, data) {
  if (pool) return pool.query("INSERT INTO submissions (kind, data) VALUES ($1, $2)", [kind, data]);
  fs.appendFileSync(FILE, JSON.stringify({ kind, data, created_at: new Date().toISOString() }) + "\n");
}
async function toSheet(kind, d) {
  const r = await fetch(SHEET_URL, {
    method: "POST", redirect: "follow",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ secret: SHEET_SECRET, kind, data: d }),
    signal: AbortSignal.timeout(15000)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error("sheet webhook failed: " + r.status);
}
// Success means the entry landed somewhere that survives a redeploy (sheet or database).
async function store(kind, d) {
  let durable = false;
  try { await save(kind, d); if (pool) durable = true; } catch (e) { console.error("db", e.message); }
  if (SHEET_URL) { try { await toSheet(kind, d); durable = true; } catch (e) { console.error(e.message); } }
  if (!durable) throw new Error("not stored");
}

const clean = (v, n = 300) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, n);
const okEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// Basic rate limit: 8 posts per 10 minutes per IP.
const hits = new Map();
function limited(ip) {
  const now = Date.now(), arr = (hits.get(ip) || []).filter(t => now - t < 600000);
  arr.push(now); hits.set(ip, arr);
  return arr.length > 8;
}

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "20kb" }));

app.post("/api/signup", async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ ok: true }); // honeypot: pretend success
  if (limited(req.ip)) return res.status(429).json({ ok: false });
  const d = {
    name: clean(b.name, 100), email: clean(b.email, 200).toLowerCase(), region: clean(b.region, 120),
    interests: (Array.isArray(b.interests) ? b.interests : []).slice(0, 6).map(x => clean(x, 80)),
    mode: clean(b.mode, 40), age_confirmed: !!b.age, terms_accepted: !!b.terms
  };
  if (!d.name || !okEmail(d.email) || !d.region || !d.age_confirmed || !d.terms_accepted) return res.status(400).json({ ok: false });
  try { await store("signup", d); res.json({ ok: true }); }
  catch (e) { console.error(e); res.status(500).json({ ok: false }); }
});

app.post("/api/contact", async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ ok: true });
  if (limited(req.ip)) return res.status(429).json({ ok: false });
  const d = { name: clean(b.name, 100), email: clean(b.email, 200), message: clean(b.message, 3000) };
  if (!d.name || !okEmail(d.email) || !d.message) return res.status(400).json({ ok: false });
  try { await store("contact", d); res.json({ ok: true }); }
  catch (e) { console.error(e); res.status(500).json({ ok: false }); }
});

app.use(express.static(path.join(__dirname, "public"), { maxAge: "1h" }));
app.get("/healthz", (_, res) => res.send("ok"));

init().then(() => app.listen(PORT, () => console.log("Tap Theory on " + PORT))).catch(e => { console.error(e); process.exit(1); });
