// Tap Theory: serves the site and sends every sign-up and message to a Google Sheet,
// which also emails info@taptheory.co (see apps-script.gs).
// SHEET_WEBHOOK_URL + SHEET_SECRET come from Railway variables.
// Optional backup: add the Postgres plugin and set DATABASE_URL.
const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const SHEET_URL = process.env.SHEET_WEBHOOK_URL || "";
const SHEET_SECRET = process.env.SHEET_SECRET || "";
// The hidden campaign page lives at /<CAMPAIGN_SLUG>. Change it in Railway variables to re-issue the link.
const CAMPAIGN_SLUG = (process.env.CAMPAIGN_SLUG || "jackpot-city-k7q2").replace(/[^a-zA-Z0-9_-]/g, "");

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
async function toSheet(kind, d, ms = 20000) {
  const r = await fetch(SHEET_URL, {
    method: "POST", redirect: "follow",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ secret: SHEET_SECRET, kind, data: d }),
    signal: AbortSignal.timeout(ms)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error("sheet webhook failed: " + r.status);
}
// Success means the entry landed somewhere that survives a redeploy (sheet or database).
async function store(kind, d) {
  let durable = false;
  const { images, ...light } = d; // screenshots go to the sheet script (Google Drive) only
  try { await save(kind, light); if (pool) durable = true; } catch (e) { console.error("db", e.message); }
  if (SHEET_URL) { try { await toSheet(kind, d, images ? 60000 : 20000); durable = true; } catch (e) { console.error(e.message); } }
  if (!durable) throw new Error("not stored");
}

const clean = (v, n = 300) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, n);
const okEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// Basic rate limit: 8 posts per 10 minutes per IP.
const hits = new Map();
function limited(ip, max = 8, bucket = "") {
  const k = bucket + ip, now = Date.now(), arr = (hits.get(k) || []).filter(t => now - t < 600000);
  arr.push(now); hits.set(k, arr);
  return arr.length > max;
}

const app = express();
app.set("trust proxy", 1);
app.use("/api/campaign/proof", express.json({ limit: "9mb" }));
app.use(express.json({ limit: "20kb" }));

app.post("/api/signup", async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ ok: true }); // honeypot: pretend success
  if (limited(req.ip, 30, "su")) return res.status(429).json({ ok: false }); // generous: mobile carriers share IPs
  const d = {
    name: clean(b.name, 100), email: clean(b.email, 200).toLowerCase(), region: clean(b.region, 120), source: clean(b.source, 160) || "direct",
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


// ---------- Tap Theory x Jackpot City campaign (hidden page, no links to it anywhere) ----------
const CANADA = ["Alberta","British Columbia","Manitoba","New Brunswick","Newfoundland and Labrador","Northwest Territories","Nova Scotia","Nunavut","Ontario","Prince Edward Island","Quebec","Saskatchewan","Yukon"];
const ID_RE = /^JC-[A-Z0-9]{6}$/;
const newId = () => { const a = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", b = crypto.randomBytes(6); return "JC-" + [...b].map(x => a[x % a.length]).join(""); };
const arr = (v, n, len) => (Array.isArray(v) ? v : []).slice(0, n).map(x => clean(x, len));
const rate = (v, na) => (na && v === "NA") ? "NA" : (Number.isInteger(+v) && +v >= 1 && +v <= 5 ? +v : null);

// Public sign-up page for sharing (Instagram stories etc.): /join?utm_source=instagram&utm_medium=story
app.get(["/join", "/join/"], (req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  res.sendFile(path.join(__dirname, "pages", "join.html"));
});

app.get(["/terms", "/terms/"], (req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  res.sendFile(path.join(__dirname, "pages", "terms.html"));
});

app.get([`/${CAMPAIGN_SLUG}`, `/${CAMPAIGN_SLUG}/`], (req, res) => {
  res.set({ "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  res.sendFile(path.join(__dirname, "private", "campaign.html"));
});

app.post("/api/campaign/register", async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ ok: true, id: newId(), eligible: false });
  if (limited(req.ip, 30, "jc")) return res.status(429).json({ ok: false });
  const c = b.consent || {};
  const d = {
    id: newId(), first_name: clean(b.first_name, 80), last_name: clean(b.last_name, 80), email: clean(b.email, 200).toLowerCase(),
    phone: clean(b.phone, 40), city: clean(b.city, 100), referral_code: clean(b.referral_code, 40), province: clean(b.province, 60),
    legal_age: c.legal_age != null && Number.isInteger(+c.legal_age) ? +c.legal_age : "", consent_statement: clean(c.statement, 500), consent_answer: clean(c.answer, 5),
    usage: clean(b.usage, 40), player_type: clean(b.player_type, 40), rg_tools: arr(b.rg_tools, 10, 80),
    consider: clean(b.consider, 5), terms_accepted: !!b.terms
  };
  if (!d.first_name || !d.last_name || !okEmail(d.email) || d.phone.length < 7 || !d.city || !d.province || d.consent_answer !== "yes" ||
      !d.usage || !d.player_type || !d.rg_tools.length || !["yes", "no"].includes(d.consider) || !d.terms_accepted) return res.status(400).json({ ok: false });
  d.eligible = CANADA.includes(d.province) && d.consider === "yes";
  d.link = `${req.protocol}://${req.get("host")}/${CAMPAIGN_SLUG}?id=${d.id}`;
  try { await store("jc_register", d); res.json({ ok: true, id: d.id, eligible: d.eligible }); }
  catch (e) { console.error(e); res.status(500).json({ ok: false }); }
});

app.post("/api/campaign/proof", async (req, res) => {
  const b = req.body || {};
  if (limited(req.ip, 30, "jc")) return res.status(429).json({ ok: false });
  const images = (Array.isArray(b.images) ? b.images : []).slice(0, 4).filter(x => typeof x === "string" && /^[A-Za-z0-9+/=]+$/.test(x) && x.length < 2500000);
  const d = { id: clean(b.id, 12).toUpperCase(), account: clean(b.acct, 200), notes: clean(b.notes, 1000), images };
  if (!ID_RE.test(d.id) || d.account.length < 3 || images.length < 2) return res.status(400).json({ ok: false });
  try { await store("jc_proof", d); res.json({ ok: true }); }
  catch (e) { console.error(e); res.status(500).json({ ok: false }); }
});

app.post("/api/campaign/feedback", async (req, res) => {
  const b = req.body || {};
  if (limited(req.ip, 30, "jc")) return res.status(429).json({ ok: false });
  const EASE = ["create", "verify", "deposit", "games", "rg", "overall"], UX = ["navigate", "find", "speed", "design", "clear", "promo", "trust"];
  const ease = {}, ux = {};
  EASE.forEach(k => ease[k] = rate((b.ease || {})[k], true));
  UX.forEach(k => ux[k] = rate((b.ux || {})[k], false));
  const d = {
    id: clean(b.id, 12).toUpperCase(), ease, keep: rate(b.keep, false), rg_used: arr(b.rg_used, 10, 60),
    issues: clean(b.issues, 3), issues_detail: clean(b.issues_detail, 1500), ux, device: clean(b.device, 30),
    liked: clean(b.liked, 2000), frustrated: clean(b.frustrated, 2000), change_one: clean(b.change_one, 1500), comments: clean(b.comments, 2000),
    confirmed: !!b.confirmed, terms_accepted: !!b.terms
  };
  const bad = !ID_RE.test(d.id) || Object.values(ease).includes(null) || Object.values(ux).includes(null) || d.keep === null || !d.rg_used.length ||
    !["yes", "no"].includes(d.issues) || !d.device || !d.liked || !d.frustrated || !d.confirmed || !d.terms_accepted;
  if (bad) return res.status(400).json({ ok: false });
  try { await store("jc_feedback", d); res.json({ ok: true }); }
  catch (e) { console.error(e); res.status(500).json({ ok: false }); }
});

app.use(express.static(path.join(__dirname, "public"), { maxAge: "1h" }));
app.get("/healthz", (_, res) => res.send("ok"));

init().then(() => app.listen(PORT, () => console.log("Tap Theory on " + PORT))).catch(e => { console.error(e); process.exit(1); });
